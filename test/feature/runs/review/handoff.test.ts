import { describe, expect, it } from 'vitest';
import { transition } from '../../../../src/feature/runs/machine/index.ts';
import { openFindings } from '../../../../src/feature/runs/types/index.ts';
import { atReview, finding, group, report, runningAttempt, step } from './helpers.ts';

const exit = { sessionId: 'review-session', usage: null, failure: null, outsideChanges: [] };
const rejected = (id: string) => ({
  verdict: 'rejected' as const,
  summary: id,
  feedback: null,
  review: { findings: [finding(id)], resolved: [] },
});

describe('managed review acceptance barriers', () => {
  it('uses only the first valid report after exit and commit, then ignores duplicate and late events', () => {
    const state = atReview();
    const seq = runningAttempt(state).seq;
    report(state, rejected('final'));
    expect(group(state)).toMatchObject({ status: 'running', pending: null, rejections: {} });
    expect(openFindings(group(state), 'review')).toEqual([]);
    expect(() => report(state, rejected('replacement'))).toThrow(/already reported/);
    const effects = transition(
      state,
      { kind: 'attempt_exited', group: 'group-1', seq, exit },
      3000,
    );
    expect(effects).toContainEqual(expect.objectContaining({ kind: 'commit', seq }));
    expect(group(state)).toMatchObject({ status: 'running', pending: null, rejections: {} });
    expect(openFindings(group(state), 'review')).toEqual([]);
    expect(() =>
      transition(state, { kind: 'report', group: 'group-1', seq, report: rejected('late') }, 3001),
    ).toThrow(/not running/);
    expect(step(state)).toEqual([]);
    transition(state, { kind: 'commit_succeeded', group: 'group-1', seq }, 3001);
    expect(group(state)).toMatchObject({
      status: 'queued',
      pending: { stepIndex: 1, managedResume: true },
      rejections: { review: 1 },
    });
    expect(openFindings(group(state), 'review').map((item) => item.id)).toEqual(['final']);
    const before = structuredClone(state);
    transition(state, { kind: 'attempt_exited', group: 'group-1', seq, exit }, 3002);
    transition(state, { kind: 'commit_succeeded', group: 'group-1', seq }, 3003);
    transition(state, { kind: 'commit_failed', group: 'group-1', seq, message: 'late' }, 3004);
    expect(state).toEqual(before);
  });

  it.each(['commit_failed', 'interrupted'] as const)(
    'does not hand off or spend budget on %s',
    (kind) => {
      const state = atReview();
      const seq = runningAttempt(state).seq;
      report(state, rejected('uncommitted'));
      transition(state, { kind: 'attempt_exited', group: 'group-1', seq, exit }, 3000);
      transition(
        state,
        kind === 'commit_failed' ? { kind, group: 'group-1', seq, message: 'disk full' } : { kind },
        3001,
      );
      expect(group(state)).toMatchObject({
        status: 'failed',
        pending: { stepIndex: 2 },
        rejections: {},
      });
      expect(openFindings(group(state), 'review')).toEqual([]);
      transition(state, { kind: 'retry', group: 'group-1' }, 3002);
      step(state);
      const current = runningAttempt(state);
      expect(current.input.review?.revision?.round).toBe(1);
      transition(state, { kind: 'commit_succeeded', group: 'group-1', seq }, 3003);
      transition(state, { kind: 'attempt_exited', group: 'group-1', seq, exit }, 3004);
      expect(current.status).toBe('running');
      expect(group(state).pending).toBeNull();
    },
  );

  it('allows needs_human followed by review of the same unconsumed implementation', () => {
    const state = atReview();
    const attempt = runningAttempt(state);
    const revision = structuredClone(attempt.input.review!.revision);
    report(state, {
      verdict: 'needs_human',
      summary: 'Need decision',
      feedback: 'Which scope?',
      humanOnly: true,
    });
    transition(state, { kind: 'attempt_exited', group: 'group-1', seq: attempt.seq, exit }, 3000);
    expect(group(state)).toMatchObject({
      status: 'needs_human',
      humanOnly: 'request',
      rejections: {},
    });
    transition(state, { kind: 'answer', group: 'group-1', answer: 'Original scope' }, 3001);
    step(state);
    expect(runningAttempt(state).input.review!.revision).toEqual(revision);
    report(state, {
      verdict: 'done',
      summary: 'Verified',
      feedback: null,
      review: { findings: [], resolved: [] },
    });
  });
});
