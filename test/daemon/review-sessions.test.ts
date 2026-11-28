import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run, start, until } from './control-harness.ts';
import { settle } from './harness.ts';
import { finding } from '../feature/runs/review/helpers.ts';

const CONFIG = `swarm:
  max: 3
  specialists:
    coder: { name: Coder, runtime: codex }
    reviewer: { name: Reviewer, runtime: codex, permissions: read }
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
  sessionId: string;
  resume: string | null;
  historyBefore: number;
  history: string[];
  historyFile: string;
  workerToken: string;
  home: string;
  prompt: string;
}

function calls(directory: string): Call[] {
  const path = join(directory, 'calls.jsonl');
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : [];
}

const implementation = (repair = false) => ({
  files: ['form.ts'],
  resolutions: repair ? [{ id: 'R1', change: 'Preserve raw values', tests: 'Matrix passed' }] : [],
  checks: [{ command: 'npm run check', result: 'passed', evidence: 'Final state checked' }],
});

describe('managed participant conversations', () => {
  it('reloads both participants after a completed done/rejected boundary without resetting manual review', async () => {
    const h = await start(
      CONFIG.replace(
        'id: code, specialist: coder',
        'id: code, specialist: coder, human_review: true',
      ),
    );
    h.script({
      code: Array.from({ length: 4 }, (_, n) => ({
        implementation: implementation(n > 1),
        write: { 'form.ts': `export const revision = ${n};\n` },
      })),
      review: [
        { verdict: 'rejected', review: { findings: [finding()], resolved: [] } },
        { review: { findings: [], resolved: [{ id: 'R1', evidence: 'Verified the repair' }] } },
      ],
    });
    const id = await run(h);
    await h.waitFor(id, (view) => view.groups[0]?.status === 'needs_human');
    await h.call('answer', { runId: id, group: 'g1', answer: 'Keep null distinct from missing' });
    await h.waitFor(
      id,
      (view) =>
        view.groups[0]?.status === 'needs_human' &&
        calls(h.fakeState).filter((call) => call.step === 'code').length === 3,
    );
    const before = calls(h.fakeState);
    expect(before.every((call) => existsSync(call.historyFile))).toBe(true);
    const saved = h.running.application.services.runs.states.get(id).groups[0]!;
    expect(saved.attempts.find((attempt) => attempt.stepId === 'review')?.report?.verdict).toBe(
      'rejected',
    );
    expect(saved.attempts.at(-1)?.report?.verdict).toBe('done');
    await h.restart();
    await h.call('answer', { runId: id, group: 'g1', answer: 'Accept the repaired scope' });
    await h.waitFor(id, (view) => view.finished);
    const all = calls(h.fakeState);
    for (const role of ['code', 'review']) {
      const own = all.filter((call) => call.step === role);
      expect(own.at(-1)?.resume).toBe(own[0]?.sessionId);
      expect(own.at(-1)?.historyBefore).toBe(own.length - 1);
      expect(own.at(-1)?.prompt).toContain('Keep null distinct from missing');
    }
    expect(all.at(-2)?.prompt).toContain('Accept the repaired scope');
  });

  it('leaves legacy rejection routing on fresh conversations and the original report contract', async () => {
    const legacy = CONFIG.replace(
      ', review: { stagnant_rounds: 5, required_checks: [npm run check] }',
      '',
    );
    const h = await start(legacy);
    h.script({
      code: [{}, {}],
      review: [{ verdict: 'rejected', feedback: 'Repair the raw value' }, {}],
    });
    const id = await run(h);
    await h.waitFor(id, (view) => view.finished);
    const all = calls(h.fakeState);
    expect(all.map((call) => call.step)).toEqual(['code', 'review', 'code', 'review']);
    expect(all.every((call) => call.resume === null && call.historyBefore === 0)).toBe(true);
    expect(new Set(all.map((call) => call.sessionId)).size).toBe(4);
    expect(all[2]?.prompt).toContain('task 1');
    expect(all[2]?.prompt).toContain('Repair the raw value');
    expect(all[2]?.prompt).not.toContain('Managed review cycle');
    await until('legacy private state removed', () => all.every((call) => !existsSync(call.home)));
  });

  it('rebuilds a full input when the private history disappeared during a human wait', async () => {
    const h = await start(CONFIG);
    h.script({
      code: [
        { verdict: 'needs_human', feedback: 'Confirm preservation' },
        { implementation: implementation(), write: { 'form.ts': 'export const ready = true;\n' } },
      ],
      review: [{ review: { findings: [], resolved: [] } }],
    });
    const id = await run(h);
    await h.waitFor(id, (view) => view.groups[0]?.status === 'needs_human');
    const first = calls(h.fakeState)[0]!;
    rmSync(first.home, { recursive: true });
    await h.restart();
    await h.call('answer', {
      runId: id,
      group: 'g1',
      answer: 'Preserve raw values; do not normalize null',
    });
    await h.waitFor(id, (view) => view.finished);
    const second = calls(h.fakeState)[1]!;
    expect(second.step).toBe('code');
    expect(second.resume).toBeNull();
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(second.historyBefore).toBe(0);
    expect(second.prompt).toContain('task 1');
    expect(second.prompt).toContain('Preserve raw values; do not normalize null');
    expect(second.workerToken).not.toBe(first.workerToken);
  });

  it('resumes both exact histories across two rejections, exit barriers and daemon reload', async () => {
    const h = await start(CONFIG);
    const reject = {
      verdict: 'rejected',
      review: {
        findings: [finding('R1', { evidence: 'FINAL reproducible payload drops the key' })],
        resolved: [],
      },
    };
    h.script({
      code: [0, 1, 2].map((n) => ({
        realWorker: true,
        implementation: implementation(n > 0),
        write: { 'form.ts': `export const revision = ${n};\n` },
        exitWaitFor: h.gate(`code-${n}`),
      })),
      review: [
        { ...reject, realWorker: true, exitWaitFor: h.gate('review-0') },
        { ...reject, realWorker: true, exitWaitFor: h.gate('review-1') },
        { verdict: 'needs_human', feedback: 'Confirm scope', realWorker: true },
        {
          realWorker: true,
          review: {
            findings: [],
            resolved: [{ id: 'R1', evidence: 'Verified raw preservation matrix' }],
          },
        },
      ],
    });
    const id = await run(h);
    const state = () => h.running.application.services.runs.states.get(id);
    for (let n = 0; n < 3; n++) {
      await until('coder report before exit', () => {
        const attempt = state().groups[0]?.attempts.at(-1);
        return attempt?.stepId === 'code' && attempt.report?.verdict === 'done';
      });
      await settle(h);
      expect(calls(h.fakeState)).toHaveLength(n * 2 + 1);
      expect(state().groups[0]?.attempts.at(-1)?.status).toBe('running');
      if (n > 0) {
        const staleReviewer = calls(h.fakeState)
          .filter((call) => call.step === 'review')
          .at(-1)!;
        await expect(
          h.call('report', {
            token: staleReviewer.workerToken,
            verdict: 'done',
            summary: 'Stale approval while the next implementation is running',
            feedback: null,
            review: { findings: [], resolved: [{ id: 'R1', evidence: 'Obsolete verification' }] },
          }),
        ).rejects.toThrow();
        expect(state().groups[0]?.attempts.at(-1)?.stepId).toBe('code');
      }
      h.open(`code-${n}`);
      if (n === 2) break;
      await h.waitFor(
        id,
        () => {
          const attempt = state().groups[0]?.attempts.at(-1);
          return attempt?.stepId === 'review' && attempt.report?.verdict === 'rejected';
        },
        10_000,
      );
      await settle(h);
      expect(calls(h.fakeState)).toHaveLength(n * 2 + 2);
      expect(state().groups[0]?.attempts.at(-1)?.status).toBe('running');
      if (n === 0) {
        const current = calls(h.fakeState).at(-1)!;
        await expect(
          h.call('report', {
            token: current.workerToken,
            verdict: 'rejected',
            summary: 'Completed review',
            feedback: null,
            review: {
              findings: [finding('R1', { evidence: 'Replacement evidence must not be delivered' })],
              resolved: [],
            },
          }),
        ).rejects.toThrow(/already reported/);
        await settle(h);
        expect(calls(h.fakeState)).toHaveLength(2);
      }
      // The waiting role has no live process, but still owns its private history.
      expect(calls(h.fakeState).every((call) => existsSync(call.historyFile))).toBe(true);
      h.open(`review-${n}`);
    }
    await h.waitFor(id, (view) => view.groups[0]?.status === 'needs_human');
    const before = calls(h.fakeState);
    await h.restart();
    await h.call('answer', {
      runId: id,
      group: 'g1',
      answer: 'Keep the original scope and raw values',
    });
    await h.waitFor(id, (view) => view.finished);
    const all = calls(h.fakeState);
    expect(all.map((call) => call.step)).toEqual([
      'code',
      'review',
      'code',
      'review',
      'code',
      'review',
      'review',
    ]);
    for (const role of ['code', 'review']) {
      const own = all.filter((call) => call.step === role);
      expect(own[0]?.resume).toBeNull();
      own.forEach((call, index) => {
        expect(call.sessionId).toBe(own[0]?.sessionId);
        expect(call.historyBefore).toBe(index);
        expect(call.home).toBe(own[0]?.home);
        if (index) {
          expect(call.resume).toBe(own[0]?.sessionId);
          expect(call.history[0]).toContain('task 1');
          for (const entry of call.history) {
            const stored = JSON.parse(entry) as { prompt: string };
            expect(stored.prompt).toContain(`Step: "${role}"`);
            expect(stored.prompt).not.toContain(`Step: "${role === 'code' ? 'review' : 'code'}"`);
          }
        }
      });
    }
    expect(all[0]?.sessionId).not.toBe(all[1]?.sessionId);
    expect(all[2]?.prompt).toContain('FINAL reproducible payload drops the key');
    expect(all[2]?.prompt.split('FINAL reproducible payload drops the key')).toHaveLength(2);
    expect(all[2]?.prompt).not.toContain('task 1');
    expect(all[2]?.prompt).not.toContain('Previous steps');
    expect(all[2]?.prompt).not.toContain('Final state checked');
    expect(all[3]?.prompt).toContain('Final state checked');
    expect(all[3]?.prompt).toContain('Preserve raw values');
    expect(new Set(all.map((call) => call.workerToken)).size).toBe(all.length);
    for (const stale of before) {
      await expect(
        h.call('report', {
          token: stale.workerToken,
          verdict: 'done',
          summary: 'Late approval',
          feedback: null,
        }),
      ).rejects.toThrow();
    }
    await until('unreachable private homes removed', () =>
      all.every((call) => !existsSync(call.home)),
    );
    expect(state().groups[0]?.attempts).toHaveLength(7);
  }, 40_000);
});
