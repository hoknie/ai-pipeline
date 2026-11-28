import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { start, run } from './control-harness.ts';
import { settle, until } from './harness.ts';
import { finding } from '../feature/runs/review/helpers.ts';

const config = (runtime: string) => `swarm:
  max: 3
  specialists:
    coder: { name: Coder, runtime: ${runtime} }
    reviewer: { name: Reviewer, runtime: ${runtime}, permissions: read }
  pipelines:
    feature:
      steps:
        - { id: code, specialist: coder }
        - id: review
          specialist: reviewer
          on_reject: { goto: code, max_rounds: 5, review: { stagnant_rounds: 5, required_checks: [npm run check] } }
`;

interface Call {
  step: string;
  prompt: string;
  message: string;
  sessionId: string;
  resume: string | null;
  historyBefore: number;
  history: string[];
  historyFile: string;
  home: string;
  workerToken: string;
}

const calls = (directory: string): Call[] =>
  readFileSync(join(directory, 'calls.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
const implementation = (repair = false) => ({
  files: ['form.ts'],
  resolutions: repair ? [{ id: 'R1', change: 'Preserve raw source', tests: 'Matrix passed' }] : [],
  checks: [{ command: 'npm run check', result: 'passed', evidence: 'PRIMARY_FINAL_GATE' }],
});

describe.each(['claude', 'opencode'])('%s managed exact sessions', (runtime) => {
  it('does not share private state between runs, groups or participant steps', async () => {
    const h = await start(config(runtime));
    h.script({
      code: [{ implementation: implementation() }],
      review: [{ review: { findings: [], resolved: [] } }],
    });
    const first = await run(h, 2);
    await h.waitFor(first, (view) => view.finished);
    const second = await run(h);
    await h.waitFor(second, (view) => view.finished);
    const all = calls(h.fakeState);
    expect(all).toHaveLength(6);
    expect(new Set(all.map((call) => call.home)).size).toBe(6);
    expect(new Set(all.map((call) => call.sessionId)).size).toBe(6);
    expect(all.every((call) => call.resume === null && call.historyBefore === 0)).toBe(true);
  });

  it('keeps both private histories across rejection rounds, process exit and reload', async () => {
    const h = await start(config(runtime));
    const reject = { verdict: 'rejected', review: { findings: [finding()], resolved: [] } };
    h.script({
      code: [
        {
          realWorker: true,
          implementation: implementation(),
          write: { 'form.ts': 'export const n = 0;\n' },
          exitWaitFor: h.gate('code-exit'),
        },
        { implementation: implementation(true), write: { 'form.ts': 'export const n = 1;\n' } },
        { verdict: 'needs_human', feedback: 'Confirm the same scope' },
        { implementation: implementation(true), write: { 'form.ts': 'export const n = 2;\n' } },
      ],
      review: [
        { ...reject, realWorker: true, exitWaitFor: h.gate('review-exit') },
        reject,
        { review: { findings: [], resolved: [{ id: 'R1', evidence: 'Raw matrix verified' }] } },
      ],
    });
    const id = await run(h);
    const state = () => h.running.application.services.runs.states.get(id);
    await until(
      'initial coder candidate',
      () => state().groups[0]?.attempts.at(-1)?.report?.verdict === 'done',
    );
    await settle(h);
    expect(calls(h.fakeState)).toHaveLength(1);
    h.open('code-exit');
    await until(
      'first review candidate',
      () => state().groups[0]?.attempts.at(-1)?.report?.verdict === 'rejected',
    );
    await settle(h);
    expect(calls(h.fakeState)).toHaveLength(2);
    expect(calls(h.fakeState).every((call) => existsSync(call.historyFile))).toBe(true);
    const reviewerToken = calls(h.fakeState)[1]!.workerToken;
    await expect(
      h.call('report', {
        token: reviewerToken,
        verdict: 'done',
        summary: 'Conflicting approval',
        feedback: null,
        review: { findings: [], resolved: [] },
      }),
    ).rejects.toThrow(/already reported/);
    await expect(
      h.call('report', {
        token: reviewerToken,
        verdict: 'rejected',
        summary: 'Duplicate rejection',
        feedback: null,
        review: { findings: [finding()], resolved: [] },
      }),
    ).rejects.toThrow(/already reported/);
    expect(state().groups[0]?.attempts.at(-1)?.report?.review?.findings[0]?.id).toBe('R1');
    expect(state().groups[0]?.attempts.at(-1)?.report?.verdict).toBe('rejected');
    expect(calls(h.fakeState)).toHaveLength(2);
    h.open('review-exit');
    await h.waitFor(id, (view) => view.groups[0]?.status === 'needs_human');
    const before = calls(h.fakeState);
    expect(before.map((call) => call.step)).toEqual(['code', 'review', 'code', 'review', 'code']);
    await h.restart();
    await h.call('answer', {
      runId: id,
      group: 'g1',
      answer: 'Keep raw nulls and the original scope',
    });
    await h.waitFor(id, (view) => view.finished);
    const all = calls(h.fakeState);
    expect(all).toHaveLength(7);
    for (const role of ['code', 'review']) {
      const own = all.filter((call) => call.step === role);
      expect(own[0]?.resume).toBeNull();
      own.forEach((call, n) => {
        expect(call.sessionId).toBe(own[0]?.sessionId);
        expect(call.historyBefore).toBe(n);
        if (n) {
          expect(call.resume).toBe(own[0]?.sessionId);
          expect(call.history[0]).toContain('task 1');
          expect(call.message).not.toContain('task 1');
          for (const stored of call.history)
            expect((JSON.parse(stored) as { prompt: string }).prompt).toContain(`Step: "${role}"`);
        }
      });
    }
    expect(all[0]?.home).not.toBe(all[1]?.home);
    expect(all[2]?.message).not.toContain('PRIMARY_FINAL_GATE');
    expect(all[3]?.message).toContain('PRIMARY_FINAL_GATE');
    expect(all[5]?.message).toContain('Keep raw nulls and the original scope');
    expect(new Set(all.map((call) => call.workerToken)).size).toBe(7);
    await expect(
      h.call('report', {
        token: all[0]!.workerToken,
        verdict: 'done',
        summary: 'Late',
        feedback: null,
      }),
    ).rejects.toThrow();
    await until('primary private histories removed', () =>
      all.every((call) => !existsSync(call.home)),
    );
  }, 40_000);

  it.each(['missing', 'metadata-only', 'partial-nonempty'])(
    'uses full input when exact history is %s even though the generation folder remains',
    async (history) => {
      const h = await start(config(runtime));
      h.script({
        code: [
          { verdict: 'needs_human', feedback: 'Continue?' },
          { implementation: implementation() },
        ],
        review: [{ review: { findings: [], resolved: [] } }],
      });
      const id = await run(h);
      await h.waitFor(id, (view) => view.groups[0]?.status === 'needs_human');
      const first = calls(h.fakeState)[0]!;
      if (history === 'missing') {
        rmSync(runtime === 'opencode' ? join(first.home, 'opencode.db') : first.historyFile);
      } else if (history === 'partial-nonempty' && runtime === 'opencode') {
        const db = new DatabaseSync(join(first.home, 'opencode.db'));
        try {
          db.prepare("UPDATE part SET data = ? WHERE json_extract(data, '$.type') = 'text'").run(
            JSON.stringify({ type: 'text', text: 'Only a surviving fragment' }),
          );
        } finally {
          db.close();
        }
      } else if (history === 'partial-nonempty') {
        writeFileSync(
          first.historyFile,
          JSON.stringify({
            type: 'user',
            message: { role: 'user', content: 'Only a surviving fragment' },
          }) + '\n',
        );
      } else if (runtime === 'opencode') {
        const db = new DatabaseSync(join(first.home, 'opencode.db'));
        try {
          db.exec('DELETE FROM part; DELETE FROM message');
        } finally {
          db.close();
        }
      } else {
        writeFileSync(
          first.historyFile,
          JSON.stringify({ sessionId: first.sessionId, summary: 'Metadata only' }),
        );
      }
      expect(existsSync(dirname(first.historyFile))).toBe(true);
      await h.restart();
      await h.call('answer', { runId: id, group: 'g1', answer: 'Preserve all raw values' });
      await h.waitFor(id, (view) => view.finished);
      const replacement = calls(h.fakeState)[1]!;
      expect(replacement.resume).toBeNull();
      expect(replacement.sessionId).not.toBe(first.sessionId);
      expect(replacement.historyBefore).toBe(0);
      expect(replacement.message).toContain('task 1');
      expect(replacement.message).toContain('Preserve all raw values');
    },
  );
});
