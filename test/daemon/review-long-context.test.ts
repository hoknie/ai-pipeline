import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RunCreated } from '../../src/presentation/ipc/contract/index.ts';
import { start } from './control-harness.ts';
import { startRun } from './harness.ts';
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
          on_reject: { goto: code, max_rounds: 10, review: { stagnant_rounds: 10, required_checks: [npm run check] } }
`;

interface Call {
  step: string;
  prompt: string;
  sessionId: string;
  resume: string | null;
  history: string[];
  historyFile: string;
  home: string;
}

function calls(directory: string): Call[] {
  return readFileSync(join(directory, 'calls.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

const implementation = (n: number) => ({
  files: ['form.ts'],
  resolutions: n ? [{ id: 'R1', change: `FRESH_RESOLUTION_${n}`, tests: `MATRIX_${n}` }] : [],
  checks: [{ command: 'npm run check', result: 'passed', evidence: `FRESH_CHECK_${n}` }],
});

describe('long managed input delivery', () => {
  it('pins accepted constraints beyond 20 attempts through compressed history, reload and replacement', async () => {
    const h = await start(CONFIG);
    const defect = finding('R1', { evidence: 'ONE_FINDING_EVIDENCE' });
    const reject = {
      verdict: 'rejected',
      summary: 'REVIEW_OUTCOME',
      review: { findings: [defect], resolved: [] },
    };
    h.script({
      code: [
        { verdict: 'needs_human', feedback: 'Confirm original constraint' },
        ...Array.from({ length: 10 }, (_, n) => [
          ...(n === 3 || n === 6
            ? [{ verdict: 'needs_human', feedback: `Confirm slice ${n}` }]
            : []),
          {
            summary: `USEFUL_IMPLEMENTATION_OUTCOME_${n}`,
            implementation: implementation(n),
            write: { 'form.ts': `export const revision = ${n};\n` },
          },
        ]).flat(),
      ],
      review: [
        ...Array.from({ length: 8 }, () => reject),
        { verdict: 'needs_human', feedback: 'Confirm late constraint' },
        reject,
        { verdict: 'needs_human', feedback: 'Confirm replacement' },
        { review: { findings: [], resolved: [{ id: 'R1', evidence: 'Verified final repair' }] } },
      ],
    });
    const task = 'ORIGINAL_LONG_TASK '.repeat(100);
    const { runId: id } = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'g1', task }],
    })) as RunCreated;
    const state = () => h.running.application.services.runs.states.get(id);
    const wait = () => h.waitFor(id, (view) => view.groups[0]?.status === 'needs_human', 40_000);
    const answer = (text: string) => h.call('answer', { runId: id, group: 'g1', answer: text });
    await wait();
    await answer('EARLY_PINNED_CONSTRAINT: preserve raw nulls');
    for (const slice of [3, 6]) {
      await wait();
      await answer(`Keep original requirements at slice ${slice}`);
    }
    await wait();
    expect(state().groups[0]!.attempts.length).toBeGreaterThan(20);
    const beforeReload = calls(h.fakeState);
    const lastCoder = beforeReload.findLast((call) => call.step === 'code')!;
    const lastReviewer = beforeReload.at(-1)!;
    const compressed = JSON.stringify({
      role: 'user',
      content: 'COMPRESSED_CONTEXT_ONLY',
      prompt: 'COMPRESSED_CONTEXT_ONLY',
    });
    // A post-exit rewrite is not verified CLI compaction: exact IDs and private files survive,
    // but the completed handoff's history no longer matches, so both roles need full input.
    for (const call of [lastCoder, lastReviewer]) {
      writeFileSync(call.historyFile, `${compressed}\n`);
    }
    const oldCount = state().groups[0]!.attempts.length;
    await h.restart();
    expect(state().groups[0]!.attempts).toHaveLength(oldCount);
    await answer('LATE_PINNED_CONSTRAINT: preserve numeric types');
    await wait();
    const afterCompression = calls(h.fakeState);
    const coderDelta = afterCompression.findLast((call) => call.step === 'code')!;
    const reviewerDelta = afterCompression
      .slice(beforeReload.length)
      .find((call) => call.step === 'review')!;
    for (const [call, original] of [
      [coderDelta, lastCoder],
      [reviewerDelta, lastReviewer],
    ]) {
      expect(call!.resume).toBeNull();
      expect(call!.sessionId).not.toBe(original!.sessionId);
      expect(call!.history).toEqual([]);
      expect(call!.prompt).toContain('ORIGINAL_LONG_TASK');
      expect(call!.prompt).toContain('EARLY_PINNED_CONSTRAINT');
      expect(call!.prompt).toContain('LATE_PINNED_CONSTRAINT');
    }
    expect(coderDelta.prompt).toContain('FRESH_CHECK_8');
    expect(coderDelta.prompt).toContain('USEFUL_IMPLEMENTATION_OUTCOME_8');
    expect(coderDelta.prompt.split('ONE_FINDING_EVIDENCE')).toHaveLength(2);
    expect(reviewerDelta.prompt).toContain('FRESH_CHECK_8');
    expect(reviewerDelta.prompt).toContain('FRESH_RESOLUTION_8');
    const waitingReviewer = afterCompression.at(-1)!;
    expect(existsSync(waitingReviewer.home)).toBe(true);
    rmSync(waitingReviewer.home, { recursive: true });
    await h.restart();
    await answer('Keep both earlier constraints');
    await h.waitFor(id, (view) => view.finished, 40_000);
    const all = calls(h.fakeState);
    const replacement = all.at(-1)!;
    expect(replacement.resume).toBeNull();
    expect(replacement.sessionId).not.toBe(waitingReviewer.sessionId);
    expect(replacement.prompt).toContain('ORIGINAL_LONG_TASK');
    expect(replacement.prompt).toContain('EARLY_PINNED_CONSTRAINT');
    expect(replacement.prompt).toContain('LATE_PINNED_CONSTRAINT');
    expect(replacement.prompt).toContain('USEFUL_IMPLEMENTATION_OUTCOME_9');
    expect(replacement.prompt).not.toContain('USEFUL_IMPLEMENTATION_OUTCOME_0');
    expect(replacement.prompt).toContain('FRESH_CHECK_9');
    expect(replacement.prompt).toContain('FRESH_RESOLUTION_9');
    const attempts = state().groups[0]!.attempts;
    expect(attempts).toHaveLength(all.length);
    for (const attempt of attempts) {
      expect(attempt.input.decisionDelivery).toEqual({
        generation: attempt.generation,
        count: attempt.input.decisionCount,
      });
    }
    const savedCoder = attempts.findLast((attempt) => attempt.stepId === 'code')!;
    expect(savedCoder.input.decisionDelivery?.count).toBe(4);
    expect(state().groups[0]!.decisions).toHaveLength(5);
    expect(attempts[1]!.report!.summary).toBe('USEFUL_IMPLEMENTATION_OUTCOME_0');
  }, 90_000);
});
