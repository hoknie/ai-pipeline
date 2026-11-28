import { describe, expect, it } from 'vitest';
import { transition } from '../../../../src/feature/runs/machine/index.ts';
import { dropResume, restartStep } from '../../../../src/feature/runs/machine/restart/index.ts';
import { temporaryStorage } from '../../storage.ts';
import { config } from '../helpers.ts';
import { applyVariant } from '../../../../src/feature/swarm-config/types/index.ts';
import {
  atReview,
  CONFIG,
  finding,
  group,
  report,
  review,
  revision,
  runningAttempt,
  step,
} from './helpers.ts';

const exit = { sessionId: 'old-session', usage: null, failure: null, outsideChanges: [] };
const approved = {
  verdict: 'done' as const,
  summary: 'Verified',
  feedback: null,
  review: { findings: [], resolved: [] },
};

describe('managed retries and human approval', () => {
  it('continues a done reviewer awaiting human review on the same implementation', () => {
    const state = atReview(
      CONFIG.replace(
        'id: review, specialist: reviewer,',
        'id: review, specialist: reviewer, human_review: true,',
      ),
    );
    const implementationSeq = runningAttempt(state).input.review!.revision!.implementationSeq;
    review(state, []);
    expect(group(state).humanOnly).toBe('review');
    transition(state, { kind: 'answer', group: 'group-1', answer: 'Approved' }, 3000);
    step(state);
    expect(runningAttempt(state).stepId).toBe('review');
    expect(runningAttempt(state).input.review!.revision!.implementationSeq).toBe(implementationSeq);
    review(state, []);
    expect(group(state).pending?.stepIndex).toBe(3);
  });

  it.each(['restart', 'cancel'] as const)(
    'waits for actual exit after %s before another attempt',
    (kind) => {
      const state = atReview();
      const old = runningAttempt(state);
      if (kind === 'restart')
        restartStep(
          { state, now: 3000, effects: [], checksCancelled: false, pausedRepair: false },
          group(state),
          old,
          { kind: 'variant', from: 'default', to: 'strong' },
        );
      else {
        transition(state, { kind: 'cancel', group: 'group-1' }, 3000);
        transition(state, { kind: 'retry', group: 'group-1' }, 3001);
      }
      expect(step(state)).toEqual([]);
      transition(state, { kind: 'attempt_exited', group: 'group-1', seq: old.seq, exit }, 3002);
      expect(step(state)).toHaveLength(1);
      expect(runningAttempt(state).seq).toBeGreaterThan(old.seq);
    },
  );

  it.each(['commit_failed', 'interrupted'] as const)(
    'preserves recovery identity after done and %s, including reload',
    (kind) => {
      const state = atReview();
      review(state, [finding()]);
      revision(state);
      revision(state);
      step(state);
      const old = runningAttempt(state);
      expect(old.input.review?.role).toBe('recovery');
      report(state, {
        verdict: 'done',
        summary: 'New strategy',
        feedback: null,
        strategy: {
          summary: 'Different approach',
          slices: [{ title: 'Invariant', acceptance: 'Tests pass' }],
        },
      });
      transition(state, { kind: 'attempt_exited', group: 'group-1', seq: old.seq, exit }, 3000);
      transition(
        state,
        kind === 'commit_failed'
          ? { kind, group: 'group-1', seq: old.seq, message: 'disk full' }
          : { kind },
        3001,
      );
      expect(group(state).pending?.recoveryFor).toBe('review');
      const store = temporaryStorage();
      try {
        store.runs.saveRun(state);
        const loaded = store.runs.loadRun(state.run.id)!;
        transition(loaded, { kind: 'retry', group: 'group-1' }, 3002);
        step(loaded);
        expect(runningAttempt(loaded).input.review?.role).toBe('recovery');
        expect(() => report(loaded, approved)).toThrow(/strategy/);
      } finally {
        store.database.close();
      }
    },
  );

  it('drops implicit managed resume when prompt or executor changes', () => {
    const state = atReview();
    group(state).pending = {
      stepIndex: 2,
      feedback: null,
      humanAnswer: null,
      resume: true,
      managedResume: true,
      keepRuntime: true,
    };
    dropResume(group(state));
    expect(group(state).pending).toEqual({
      stepIndex: 2,
      feedback: null,
      humanAnswer: null,
      resume: false,
    });
  });

  it('does not reuse a reviewer session after a waiting step additional_prompt changes', () => {
    const text =
      CONFIG +
      '      variants:\n        scoped:\n          steps:\n            review: { additional_prompt: Verify the new scope }\n';
    const state = atReview(text);
    const old = runningAttempt(state);
    report(state, { verdict: 'needs_human', summary: 'Need scope', feedback: 'Which scope?' });
    transition(state, { kind: 'attempt_exited', group: 'group-1', seq: old.seq, exit }, 3000);
    group(state).pending!.managedResume = true;
    transition(
      state,
      {
        kind: 'variant_set',
        variant: 'scoped',
        config: applyVariant(config(text), 'feature', 'scoped'),
      },
      3001,
    );
    transition(state, { kind: 'answer', group: 'group-1', answer: 'New scope' }, 3002);
    step(state);
    expect(runningAttempt(state).resumeSession).toBeNull();
    expect(runningAttempt(state).generation).not.toBe(old.generation);
  });

  it('round trips the exact variant and reasoning effort of an attempt', () => {
    const state = atReview();
    Object.assign(runningAttempt(state), { variant: 'high', reasoningEffort: 'xhigh' });
    const store = temporaryStorage();
    try {
      store.runs.saveRun(state);
      expect(runningAttempt(store.runs.loadRun(state.run.id)!)).toMatchObject({
        variant: 'high',
        reasoningEffort: 'xhigh',
      });
    } finally {
      store.database.close();
    }
  });

  it.each([
    ['opencode', 'variant: high'],
    ['opencode', 'reasoning_effort: high'],
  ])('resumes a compatible %s managed session after reload with %s', (runtime, option) => {
    const text = CONFIG.replace(
      'name: Reviewer, permissions: read',
      `name: Reviewer, permissions: read, runtime: ${runtime}, model: example/model, ${option}`,
    );
    const state = atReview(text);
    const old = runningAttempt(state);
    report(state, { verdict: 'needs_human', summary: 'Need scope', feedback: 'Which scope?' });
    transition(state, { kind: 'attempt_exited', group: 'group-1', seq: old.seq, exit }, 3000);
    const store = temporaryStorage();
    try {
      store.runs.saveRun(state);
      const loaded = store.runs.loadRun(state.run.id)!;
      transition(loaded, { kind: 'answer', group: 'group-1', answer: 'Original scope' }, 3001);
      step(loaded);
      expect(runningAttempt(loaded).resumeSession).toBe('old-session');
      expect(runningAttempt(loaded).generation).toBe(old.generation);
    } finally {
      store.database.close();
    }
  });
});
