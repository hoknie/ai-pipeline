import { describe, expect, it } from 'vitest';
import { transition } from '../../../../src/feature/runs/machine/index.ts';
import { reviewAssignment, validateCycleReport } from '../../../../src/feature/runs/types/index.ts';
import { atReview, code, finding, group, report, review, runningAttempt, step } from './helpers.ts';
import { run } from '../helpers.ts';

const approval = {
  verdict: 'done' as const,
  summary: 'Verified',
  feedback: null,
  review: { findings: [], resolved: [] },
};

describe('daemon-owned review revisions', () => {
  it('preserves report replacement for legacy attempts', () => {
    const state = run(1);
    step(state);
    expect(runningAttempt(state).input.review).toBeUndefined();
    report(state, { verdict: 'rejected', summary: 'First', feedback: 'Repair' });
    report(state, { verdict: 'done', summary: 'Replacement', feedback: null });
    expect(runningAttempt(state).report?.summary).toBe('Replacement');
  });

  it('accepts a corrected invalid report but keeps the first valid report until exit', () => {
    const state = atReview();
    const attempt = runningAttempt(state);
    expect(() => report(state, { ...approval, verdict: 'rejected' })).toThrow(/invalid report/);
    expect(attempt.report).toBeNull();
    report(state, {
      ...approval,
      verdict: 'rejected',
      review: { findings: [finding()], resolved: [] },
    });
    const accepted = structuredClone(attempt.report);
    expect(() => report(state, approval)).toThrow(/already reported/);
    expect(() =>
      report(state, { ...approval, verdict: 'needs_human', feedback: 'Replace?' }),
    ).toThrow(/already reported/);
    expect(attempt.report).toEqual(accepted);
    expect(step(state)).toEqual([]);
    const effects = transition(
      state,
      {
        kind: 'attempt_exited',
        group: 'group-1',
        seq: attempt.seq,
        exit: { sessionId: 'review-session', usage: null, failure: null, outsideChanges: [] },
      },
      3000,
    );
    for (const effect of effects) {
      if (effect.kind === 'commit' && effect.seq !== undefined)
        transition(state, { kind: 'commit_succeeded', group: 'group-1', seq: effect.seq }, 3001);
    }
    step(state);
    expect(runningAttempt(state).stepId).toBe('code');
    expect(runningAttempt(state).input.review?.findings.map((item) => item.id)).toEqual(['R1']);
  });

  it('assigns the first implementation and two newer repairs without using Attempt.round', () => {
    const state = atReview();
    for (let round = 1; round <= 3; round++) {
      const reviewer = runningAttempt(state);
      const revision = reviewer.input.review!.revision!;
      expect(revision).toMatchObject({
        run: state.run.id,
        group: 'group-1',
        reviewerStep: 'review',
        implementationStep: 'code',
        round,
      });
      const implementation = group(state).attempts.find(
        (item) => item.seq === revision.implementationSeq,
      )!;
      expect(implementation.report?.handoff).toBe('accepted');
      expect(implementation.input.review?.revision).toEqual(revision);
      review(state, [finding()]);
      if (round < 3) {
        step(state);
        code(state);
        step(state);
      }
    }
  });

  it.each(['group', 'step', 'round', 'seq', 'run', 'legacy'] as const)(
    'rejects a %s assignment mutation',
    (mutation) => {
      const state = atReview();
      const attempt = runningAttempt(state);
      const revision = attempt.input.review!.revision!;
      if (mutation === 'group') revision.group = 'other';
      if (mutation === 'step') revision.implementationStep = 'plan';
      if (mutation === 'round') revision.round++;
      if (mutation === 'seq') revision.implementationSeq!--;
      if (mutation === 'run') revision.run = 'other-run';
      if (mutation === 'legacy') delete attempt.input.review!.revision;
      expect(validateCycleReport(group(state), attempt, approval)).toMatch(
        /revision|round|implementation/,
      );
      expect(() => report(state, approval)).toThrow(/invalid report/);
      expect(attempt.report).toBeNull();
    },
  );

  it('does not rediscover a consumed implementation on skip or an explicit retry of review', () => {
    const state = atReview();
    const consumed = runningAttempt(state).input.review!.revision!.implementationSeq;
    review(state, [finding()]);
    expect(() => transition(state, { kind: 'step_skip', step: 'code', skip: true }, 3000)).toThrow(
      /skipped step/,
    );
    group(state).pending = { stepIndex: 2, resume: false, feedback: null, humanAnswer: null };
    expect(
      reviewAssignment(state.run, group(state), group(state).pending!)?.revision?.implementationSeq,
    ).toBeUndefined();
    step(state);
    const implementation = runningAttempt(state);
    expect(implementation).toMatchObject({
      stepId: 'code',
      input: { review: { role: 'implementation', revision: { round: 2 } } },
    });
    expect(group(state)).toMatchObject({ rejections: { review: 1 }, humanOnly: null });
    expect(() => report(state, approval)).toThrow(/managed implementer must supply implementation/);
    transition(state, { kind: 'cancel', group: 'group-1' }, 3000);
    transition(state, { kind: 'retry', group: 'group-1' }, 3001);
    expect(step(state)).toEqual([]);
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: 'group-1',
        seq: implementation.seq,
        exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
      },
      3002,
    );
    step(state);
    expect(runningAttempt(state).seq).toBeGreaterThan(implementation.seq);
    expect(runningAttempt(state)).toMatchObject({
      stepId: 'code',
      input: { review: { role: 'implementation', revision: { round: 2 } } },
    });
    expect(() => report(state, approval)).toThrow(/managed implementer must supply implementation/);
    expect(group(state).humanOnly).toBeNull();
    expect(group(state).rejections.review).toBe(1);
    expect(group(state).attempts.find((item) => item.seq === consumed)?.report?.handoff).toBe(
      'accepted',
    );
  });

  it('cannot use a done implementation with unprovable legacy ownership', () => {
    const state = atReview();
    const implementation = group(state).attempts.find((item) => item.stepId === 'code')!;
    delete implementation.input.review!.revision;
    expect(validateCycleReport(group(state), runningAttempt(state), approval)).toMatch(
      /fresh completed implementation/,
    );
  });
});
