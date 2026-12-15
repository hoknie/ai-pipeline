import { describe, expect, it } from 'vitest';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { group, step, runningAttempt } from './helpers.ts';
import { setup, failures } from './progress-recovery-helpers.ts';
import { freshPending, stepsOf } from '../../../src/feature/runs/types/index.ts';

describe('progress recovery controls', () => {
  it.each([
    ['review', 0, 'needs_human', 1],
    ['review', 2, 'running', 2],
    ['other-review', 0, 'running', 1],
    ['other-review', 2, 'running', 1],
  ] as const)(
    'reserves only for the assigned cycle: %s, limit %i',
    (reviewer, limit, status, count) => {
      const state = setup('enforce');
      const g = group(state);
      // Start at the scheduler boundary: the previous owner is already paid and released.
      const prior = runningAttempt(state);
      prior.status = 'finished';
      prior.finishedAt = 2000;
      transition(
        state,
        { kind: 'unit_writer_exited', scope: prior.input.singleUnit!, elapsedMs: 5 },
        2000,
      );
      Object.assign(g.singleUnit!.admissions[0]!, {
        exited: true,
        revoked: true,
        spawned: true,
        runtimeExited: true,
        tokenUsageKnown: true,
        finalTokens: 8,
      });
      g.status = 'queued';
      const steps = stepsOf(state.run, g);
      const source = steps.find((s) => s.id === 'review')!;
      steps.push({
        ...source,
        id: 'other-review',
        onReject: { ...source.onReject!, goto: 'plan' },
      });
      state.run.implementationContinuation!.maxContinuations = limit;
      g.pending = {
        ...freshPending(steps.findIndex((s) => s.id === 'plan')),
        recoveryFor: reviewer,
      };
      step(state, 2005);
      expect(g.status).toBe(status);
      expect(g.singleUnit!.admissions).toHaveLength(count);
      if (status === 'running') {
        expect(runningAttempt(state).input.review?.role).toBe('recovery');
        expect(Boolean(runningAttempt(state).input.singleUnit)).toBe(reviewer === 'review');
      }
    },
  );

  it.each(['paused', 'cancel', 'observe'] as const)(
    '%s creates no automatic recovery execution',
    (control) => {
      const state = setup(control === 'observe' ? 'observe' : 'enforce');
      const { scope, effects } = failures(state);
      if (control === 'observe') {
        expect(effects).toEqual([]);
        expect(runningAttempt(state).progressDecision?.disposition).toBe('observed');
      } else {
        transition(
          state,
          control === 'paused' ? { kind: 'hold', hold: 'paused' } : { kind: 'cancel', group: null },
          1800,
        );
        transition(
          state,
          {
            kind: 'attempt_exited',
            seq: scope.attemptSeq,
            group: scope.groupId,
            exit: {
              writerTreeExited: true,
              sessionId: null,
              usage: { inputTokens: 1, outputTokens: 0 },
              outsideChanges: [],
              failure: null,
            },
          },
          1801,
        );
        if (control === 'paused') transition(state, { kind: 'hold', hold: null }, 1802);
        expect(step(state, 1803)).toEqual([]);
      }
      expect(group(state).singleUnit!.admissions).toHaveLength(1);
      expect(group(state).rejections).toEqual({});
    },
  );

  it.each(['max_rounds', 'max_continuations'] as const)(
    'records known %s exhaustion despite an unresolved tree',
    (reason) => {
      const state = setup('enforce');
      if (reason === 'max_rounds') group(state).rejections.review = 8;
      else state.run.implementationContinuation!.maxContinuations = 0;
      const { effects } = failures(state);
      expect(effects.map((e) => e.kind)).toEqual(['stop_attempt']);
      const g = group(state);
      expect(g).toMatchObject({
        status: 'needs_human',
        humanOnly: 'request',
        singleUnit: {
          continuation: { stopReason: reason },
          admissions: [{ revoked: true, exited: false }],
        },
      });
      expect(g.attempts.at(-1)?.progressDecision).toMatchObject({
        disposition: 'human_only',
        budget: { reason },
      });
      expect(() =>
        transition(
          state,
          { kind: 'answer', group: g.slug, answer: 'continue', by: 'autopilot' },
          2000,
        ),
      ).toThrow();
      expect(step(state)).toEqual([]);
    },
  );

  it('rechecks wall budget after writer exit instead of spending an expired intent', () => {
    const state = setup('enforce');
    const { scope } = failures(state);
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: scope.groupId,
        seq: scope.attemptSeq,
        exit: {
          writerTreeExited: true,
          sessionId: null,
          usage: { inputTokens: 1, outputTokens: 1 },
          outsideChanges: [],
          failure: null,
        },
      },
      30000,
    );
    expect(step(state, 30000)).toEqual([]);
    expect(group(state).attempts.at(-1)?.progressDecision).toMatchObject({
      disposition: 'human_only',
      budget: { reason: 'unit_wall' },
    });
    expect(group(state).singleUnit?.admissions).toHaveLength(1);
  });
});
