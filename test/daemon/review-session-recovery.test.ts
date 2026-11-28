import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { start, run } from './control-harness.ts';
import { settle, until } from './harness.ts';
import { finding } from '../feature/runs/review/helpers.ts';

const CONFIG = `swarm:
  max: 3
  specialists:
    planner: { name: Planner, runtime: codex }
    coder: { name: Coder, runtime_chain: ordinary }
    strong: { name: Strong, runtime_chain: strengthened }
    reviewer: { name: Reviewer, runtime: codex, permissions: read }
  chains:
    ordinary:
      name: Ordinary
      mode: on_error
      runtimes: [{ runtime: codex, model: ordinary-model }]
    strengthened:
      name: Strengthened
      mode: on_error
      runtimes: [{ runtime: copilot, model: strong-model }]
  pipelines:
    feature:
      steps:
        - { id: plan, specialist: planner }
        - { id: code, specialist: coder }
        - id: review
          specialist: reviewer
          on_reject:
            goto: code
            max_rounds: 3
            review: { stagnant_rounds: 2, recovery_step: plan, escalation_specialist: strong, required_checks: [npm run check] }
`;

interface Call {
  step: string;
  mode: string;
  prompt: string;
  resume: string | null;
  sessionId: string;
  historyBefore: number;
  home: string;
  workerToken: string;
}

describe('managed recovery session isolation', () => {
  it('uses the strengthened specialist own chain and full input, then preserves the human-only limit', async () => {
    const h = await start(CONFIG);
    h.script({
      plan: [
        {},
        {
          strategy: {
            summary: 'Use a lossless source model',
            slices: [{ title: 'Raw model', acceptance: 'Keep null distinct from missing' }],
          },
        },
      ],
      code: Array.from({ length: 4 }, (_, n) => ({
        realWorker: n === 3,
        write: { 'form.ts': `export const attempt = ${n};\n` },
        implementation: {
          files: ['form.ts'],
          resolutions: n ? [{ id: 'R1', change: 'Use raw values', tests: 'Matrix passed' }] : [],
          checks: [{ command: 'npm run check', result: 'passed', evidence: 'Final state checked' }],
        },
      })),
      review: [{ verdict: 'rejected', review: { findings: [finding()], resolved: [] } }],
    });
    const id = await run(h);
    const result = await h.waitFor(id, (view) => view.groups[0]?.humanOnly === 'review_cycle');
    expect(result.groups[0]?.status).toBe('needs_human');
    const calls = readFileSync(join(h.fakeState, 'calls.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Call);
    const code = calls.filter((call) => call.step === 'code');
    expect(code.map((call) => call.mode)).toEqual(['codex', 'codex', 'codex', 'copilot']);
    expect(code.map((call) => call.historyBefore)).toEqual([0, 1, 2, 0]);
    const strong = code[3]!;
    expect(strong.resume).toBeNull();
    expect(strong.sessionId).not.toBe(code[0]?.sessionId);
    expect(strong.prompt).toContain('task 1');
    expect(strong.prompt).toContain('Use a lossless source model');
    expect(strong.prompt).toContain('Keep null distinct from missing');
    expect(strong.prompt).toContain('Payload drops the key');
    const state = h.running.application.services.runs.states.get(id);
    expect(
      state.groups[0]?.attempts.filter((attempt) => attempt.stepId === 'code').at(-1),
    ).toMatchObject({
      specialist: 'strong',
      runtime: 'copilot',
      model: 'strong-model',
      chainIndex: 0,
    });
    await until('superseded coder home removed', () => !existsSync(code[0]!.home));
    expect(existsSync(strong.home)).toBe(true);
    await h.restart();
    await settle(h);
    expect((await h.status(id)).groups[0]?.humanOnly).toBe('review_cycle');
    expect(
      (await h.group(id, 'g1')).attempts.filter((attempt) => attempt.stepId === 'code'),
    ).toHaveLength(4);
    await expect(
      h.call('report', {
        token: code[0]!.workerToken,
        verdict: 'done',
        summary: 'Old report',
        feedback: null,
      }),
    ).rejects.toThrow();
  }, 35_000);
});
