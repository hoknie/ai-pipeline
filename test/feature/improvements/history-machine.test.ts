import { describe, expect, it } from 'vitest';
import { terminalFacts } from '../../../src/app/improvements/history.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import type { DeliveryResult } from '../../../src/feature/runs/machine/events.ts';
import type { RunState } from '../../../src/feature/runs/types/index.ts';
import { temporaryStorage } from '../storage.ts';
import { finish, group, run, runningAttempt, step } from '../runs/helpers.ts';

function merged(): RunState {
  const state = run(1);
  state.run.origin = 'ordinary';
  state.run.config.delivery.auto = false;
  for (let index = 0; index < 4; index++) {
    step(state);
    finish(state, 'done');
  }
  transition(
    state,
    {
      kind: 'merge_finished',
      group: 'group-1',
      outcome: { kind: 'merged', commit: 'abc' },
    },
    3000,
  );
  return state;
}

function deliver(state: RunState, result: DeliveryResult, now: number): void {
  transition(state, { kind: 'deliver_requested', groups: null, force: false, files: [] }, now - 1);
  transition(state, { kind: 'delivery_finished', result }, now);
}

function roundTrip(state: RunState): RunState {
  const store = temporaryStorage();
  try {
    store.runs.saveRun(state);
    return store.runs.loadRun(state.run.id)!;
  } finally {
    store.database.close();
  }
}

describe('machine-produced durable history', () => {
  it.each(['applied', 'manual', 'failed'] as const)(
    'retains real conflicts after %s delivery and SQLite reload',
    (next) => {
      const state = merged();
      deliver(
        state,
        { kind: 'refused', conflict: true, files: ['source.ts'], reason: 'overlap' },
        4000,
      );
      expect(group(state).delivery.conflicts).toEqual(['source.ts']);
      const facts = terminalFacts(state);
      expect(facts).toEqual([expect.objectContaining({ reason: 'apply_conflict', at: 4000 })]);
      if (next === 'manual') transition(state, { kind: 'delivered_marked', groups: null }, 5000);
      else
        deliver(
          state,
          next === 'applied'
            ? { kind: 'applied', files: ['source.ts'], conflicts: [], commit: null }
            : { kind: 'failed', message: 'git unavailable' },
          5000,
        );
      expect(terminalFacts(roundTrip(state))).toEqual(facts);
    },
  );

  it('does not count dirty-tree refusal as conflict and gives same-time conflicts distinct identities', () => {
    const state = merged();
    deliver(state, { kind: 'refused', files: ['source.ts'], reason: 'conflict in prose' }, 4000);
    expect(terminalFacts(state)).toEqual([]);
    for (let index = 0; index < 2; index++) {
      deliver(
        state,
        { kind: 'refused', conflict: true, files: ['source.ts'], reason: 'overlap' },
        5000,
      );
    }
    const facts = terminalFacts(roundTrip(state));
    expect(facts).toHaveLength(2);
    expect(new Set(facts.map((fact) => fact.id)).size).toBe(2);
  });

  it('retains the initial conflict when the resolver succeeds', () => {
    const state = merged();
    state.run.config.delivery.resolver = 'coder';
    state.run.config.delivery.resolverRounds = 1;
    deliver(
      state,
      { kind: 'refused', conflict: true, files: ['source.ts'], reason: 'overlap' },
      4000,
    );
    expect(state.run.pendingDelivery?.round).toBe(1);
    transition(state, { kind: 'resolve_prepared', conflicts: [] }, 4500);
    transition(
      state,
      {
        kind: 'delivery_finished',
        result: {
          kind: 'applied',
          files: ['source.ts'],
          conflicts: [],
          commit: null,
        },
      },
      5000,
    );
    expect(terminalFacts(roundTrip(state))).toEqual([
      expect.objectContaining({ reason: 'apply_conflict', at: 4000 }),
    ]);
  });

  it.each([false, true])('counts only accepted rejection routing (outside stop: %s)', (outside) => {
    const state = run(1);
    state.run.origin = 'ordinary';
    state.run.config.outsideChanges = 'stop';
    step(state);
    finish(state, 'done');
    step(state);
    finish(state, 'done');
    const review = state.run.config.pipelines
      .find((pipeline) => pipeline.id === 'feature')!
      .steps.find((candidate) => candidate.id === 'review')!;
    review.onReject!.maxRounds = 0;
    step(state);
    const attempt = runningAttempt(state);
    transition(
      state,
      {
        kind: 'report',
        group: 'group-1',
        seq: attempt.seq,
        report: {
          verdict: 'rejected',
          summary: 'review rejected',
          feedback: 'fix',
          rejection: { reason: 'review_return', at: 1, attemptLimit: true },
        },
      },
      4000,
    );
    expect(attempt.report?.rejection).toBeUndefined();
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: 'group-1',
        seq: attempt.seq,
        exit: {
          sessionId: null,
          usage: null,
          failure: null,
          outsideChanges: outside ? ['outside.ts'] : [],
        },
      },
      4500,
    );
    expect(group(state).rejections.review ?? 0).toBe(outside ? 0 : 1);
    transition(state, { kind: 'cancel', group: null }, 5000);
    const facts = terminalFacts(roundTrip(state));
    expect(facts.map((fact) => fact.reason)).toEqual(
      outside ? [] : ['review_return', 'attempt_limit'],
    );
    expect(facts.every((fact) => fact.at === 4500)).toBe(true);
  });
});
