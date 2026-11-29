import { describe, expect, it } from 'vitest';
import { transition } from '../../../../src/feature/runs/machine/index.ts';
import type { Report, RunState } from '../../../../src/feature/runs/types/index.ts';
import { temporaryStorage } from '../../storage.ts';
import { terminalFacts } from '../../../../src/app/improvements/history.ts';
import {
  atReview,
  code,
  CONFIG,
  finding,
  group,
  report,
  review,
  revision,
  runningAttempt,
  step,
} from './helpers.ts';

function reload(state: RunState): RunState {
  const store = temporaryStorage();
  try {
    store.runs.saveRun(state);
    return store.runs.loadRun(state.run.id)!;
  } finally {
    store.database.close();
  }
}

function outsideHandoff(state: RunState, value: Report): number {
  state.run.config.outsideChanges = 'stop';
  const seq = runningAttempt(state).seq;
  report(state, value);
  const effects = transition(
    state,
    {
      kind: 'attempt_exited',
      group: 'group-1',
      seq,
      exit: { sessionId: 'session', usage: null, failure: null, outsideChanges: ['README.md'] },
    },
    3000,
  );
  expect(effects).toEqual([expect.objectContaining({ kind: 'commit', seq })]);
  expect(group(state).status).toBe('running');
  expect(transition(state, { kind: 'commit_succeeded', group: 'group-1', seq }, 3001)).toEqual([]);
  expect(group(state)).toMatchObject({
    status: 'needs_human',
    pending: { deferredVerdict: seq },
  });
  expect(group(state).question).toContain('README.md');
  expect(step(state)).toEqual([]);
  return seq;
}

function answerOutside(state: RunState): void {
  expect(
    transition(state, { kind: 'answer', group: 'group-1', answer: 'Working copy checked' }, 4000),
  ).toEqual([]);
  expect(group(state).pending?.deferredVerdict).toBeUndefined();
}

function history(state: RunState) {
  const terminal = structuredClone(state);
  terminal.run.origin = 'ordinary';
  transition(terminal, { kind: 'cancel', group: null }, 9000);
  return terminalFacts(terminal);
}

describe('outside-change stops after managed handoff', () => {
  it.each([1, 8])(
    'applies a deferred rejection once with budget %s after answer and reload',
    (max) => {
      let state = atReview(CONFIG.replace('max_rounds: 8', `max_rounds: ${max}`));
      review(state, [finding()]);
      step(state);
      code(state);
      step(state);
      const seq = outsideHandoff(state, {
        verdict: 'rejected',
        summary: 'Still broken',
        feedback: null,
        review: { findings: [finding()], resolved: [] },
      });
      expect(group(state).rejections.review).toBe(1);
      state = reload(state);
      expect(group(state).rejections.review).toBe(1);
      expect(history(state).map((fact) => fact.reason)).toEqual(['review_return']);
      answerOutside(state);
      expect(group(state).rejections.review).toBe(2);
      expect(group(state).pending).toMatchObject({ stepIndex: 1, managedResume: true });
      state = reload(state);
      const facts = history(state);
      expect(facts.map((fact) => fact.reason)).toEqual(
        max === 1
          ? ['review_return', 'review_return', 'attempt_limit']
          : ['review_return', 'review_return'],
      );
      expect(
        facts
          .filter((fact) => fact.evidenceRef.endsWith(`/attempts/${seq}`))
          .every((fact) => fact.at === 4000),
      ).toBe(true);
      expect(transition(state, { kind: 'commit_succeeded', group: 'group-1', seq }, 4001)).toEqual(
        [],
      );
      expect(group(state).rejections.review).toBe(2);
      if (max === 1) {
        expect(group(state)).toMatchObject({ status: 'needs_human', humanOnly: 'review_cycle' });
        expect(group(state).question).toContain('review limit exhausted');
        for (const by of ['autopilot', 'observer'] as const) {
          expect(() =>
            transition(state, { kind: 'answer', group: 'group-1', answer: 'Continue', by }, 4002),
          ).toThrow(/only for a person/);
        }
        expect(step(state)).toEqual([]);
        transition(state, { kind: 'answer', group: 'group-1', answer: 'One more revision' }, 4003);
      }
      step(state);
      expect(runningAttempt(state).stepId).toBe('code');
      expect(group(state).rejections.review).toBe(2);
    },
  );

  it('releases accepted recovery to implementation instead of repeating an untagged strategy step', () => {
    let state = atReview();
    review(state, [finding()]);
    revision(state);
    revision(state);
    step(state);
    expect(runningAttempt(state).input.review?.role).toBe('recovery');
    const strategy = {
      summary: 'Preserve the raw source',
      slices: [{ title: 'Raw values', acceptance: 'Rename preserves null and missing keys' }],
    };
    const seq = outsideHandoff(state, {
      verdict: 'done',
      summary: 'New strategy',
      feedback: null,
      strategy,
    });
    state = reload(state);
    answerOutside(state);
    expect(group(state).pending).toMatchObject({ stepIndex: 1, managedResume: true });
    expect(group(state).rejections.review).toBe(3);
    state = reload(state);
    transition(state, { kind: 'commit_succeeded', group: 'group-1', seq }, 4001);
    step(state);
    expect(runningAttempt(state)).toMatchObject({ stepId: 'code', specialist: 'strong' });
    expect(runningAttempt(state).input.review?.strategy).toEqual(strategy);
    expect(
      group(state).attempts.filter((item) => item.input.review?.role === 'recovery'),
    ).toHaveLength(1);
  });
});
