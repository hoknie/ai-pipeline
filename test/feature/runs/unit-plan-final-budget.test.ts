import { describe, expect, it } from 'vitest';
import { dispatch, transition } from '../../../src/feature/runs/machine/index.ts';
import { continuationBudget } from '../../../src/feature/runs/machine/unit/budget.ts';
import { interruptFinalGate } from '../../../src/feature/runs/machine/unit-plan/interruption.ts';
import {
  finishFinal,
  installPlan,
  projectUnitStatus,
  startFinal,
} from '../../../src/feature/runs/machine/unit-plan/revision.ts';
import { finalBudgetSpent } from '../../../src/feature/runs/machine/unit-plan/final-budget.ts';
import type { Group } from '../../../src/feature/runs/types/index.ts';
import { openStorage, temporaryStorage } from '../storage.ts';
import { acceptCurrent, atFinal, context, started } from './unit-plan.helpers.ts';

function replan(group: Group, revision: string): void {
  const parent = group.unitPlan!.revision;
  installPlan(group, { ...structuredClone(parent), revision, parentRevision: parent.revision });
}

import { specialistsOf } from '../../../src/feature/agents/types/permissions.ts';
it('refreshes future assignments without reopening the writer on failed final retry', () => {
  const f = atFinal();
  finishFinal(context(f.state), f.group.slug, f.attempt.seq, [], 700, 'failed');
  const specialists = specialistsOf(f.state.run.config);
  specialists.specialists[0]!.prompt = 'new prompt';
  const plan = structuredClone(f.group.unitPlan!.revision);
  const effects = transition(f.state, { kind: 'retry', group: f.group.slug, specialists }, 2700);
  expect(f.state.run.config.specialists[0]!.prompt).toBe('new prompt');
  expect(f.group.unitPlan!.revision).toEqual(plan);
  expect(effects.filter((e) => e.kind === 'run_unit_final')).toHaveLength(1);
});
describe('cumulative unit-plan final-check budget', () => {
  it.each(['agent', 'wall'] as const)(
    'keeps the final %s budget stop after human acknowledgement and two database restarts',
    (limit) => {
      const f = started();
      for (let index = 0; index < 2; index++) {
        acceptCurrent(f.state);
        dispatch([f.state], 2000 + index);
      }
      if (limit === 'agent') f.state.run.implementationContinuation!.stepAgentMs = 999;
      else f.state.run.implementationContinuation!.stepWallMs = 10;
      const effects = acceptCurrent(f.state);
      expect(effects).toEqual([]);
      expect(f.group.unitPlan!.final).toMatchObject({
        status: 'failed',
        reservedMs: 0,
        reason: 'step budget exhausted',
        attempt: 0,
      });
      const snapshot = structuredClone(f.group);
      let store = temporaryStorage();
      const path = String(store.database.prepare('PRAGMA database_list').get()!.file);
      try {
        store.runs.saveRun(f.state);
        for (let restart = 0; restart < 2; restart++) {
          store.database.close();
          store = openStorage(path);
          const state = store.runs.loadRun(f.state.run.id)!;
          const group = state.groups[0]!;
          const attempts = structuredClone(group.attempts);
          expect(group).toMatchObject({ status: 'needs_human', humanOnly: 'request' });
          for (const by of ['autopilot', 'observer'] as const)
            expect(() =>
              transition(
                state,
                { kind: 'answer', group: group.slug, answer: 'continue', by },
                2600,
              ),
            ).toThrow(/only for a person/);
          expect(
            transition(
              state,
              {
                kind: 'answer',
                group: group.slug,
                answer: 'Acknowledged: do not refill the budget',
                by: 'human',
              },
              2700,
            ),
          ).toEqual([]);
          expect(group).toMatchObject({
            status: 'needs_human',
            humanOnly: 'request',
            question: snapshot.question,
          });
          expect(group.decisions.at(-1)?.answer).toBe('Acknowledged: do not refill the budget');
          expect(group.unitPlan).toEqual(snapshot.unitPlan);
          expect(group.singleUnit).toEqual(snapshot.singleUnit);
          expect(group.attempts).toEqual(attempts);
          expect(dispatch([state], 2800)).toEqual([]);
          expect(() => transition(state, { kind: 'retry', group: group.slug }, 2900)).toThrow(
            /failed or cancelled/,
          );
          finishFinal(context(state), group.slug, group.attempts.at(-1)!.seq, [], 0);
          expect(group.unitPlan!.final!.status).toBe('failed');
          expect(group.status).toBe('needs_human');
          store.runs.saveRun(state);
        }
      } finally {
        store.database.close();
      }
    },
  );

  it.each(['paused', 'frozen'] as const)(
    'defers a %s retry until release and starts once when released before retry',
    (hold) => {
      const f = atFinal();
      finishFinal(context(f.state), f.group.slug, f.attempt.seq, [], 700, 'failed');
      transition(f.state, { kind: 'hold', hold }, 2600);
      const spent = finalBudgetSpent(f.group.unitPlan);
      const number = f.group.unitPlan!.final!.attempt;
      const waiting = transition(f.state, { kind: 'retry', group: f.group.slug }, 2700);
      expect(f.group.unitPlan!.final!.status).toBe('pending');
      expect(f.group.unitPlan!.final!.reservedMs).toBe(0);
      expect(f.group.unitPlan!.final!.attempt).toBe(number);
      expect(finalBudgetSpent(f.group.unitPlan)).toBe(spent);
      expect(waiting.some((e) => e.kind === 'run_unit_final')).toBe(false);
      const released = transition(f.state, { kind: 'hold', hold: null }, 2800);
      expect(released.filter((e) => e.kind === 'run_unit_final')).toHaveLength(1);
      expect(f.group.unitPlan!.final!.attempt).toBe(number + 1);
      expect(transition(f.state, { kind: 'hold', hold: null }, 2801)).toEqual([]);
      finishFinal(context(f.state), f.group.slug, f.attempt.seq, [], 100, 'failed again');
      transition(f.state, { kind: 'hold', hold }, 2900);
      expect(transition(f.state, { kind: 'hold', hold: null }, 2950)).toEqual([]);
      const explicit = transition(f.state, { kind: 'retry', group: f.group.slug }, 3000);
      expect(f.state.run.hold).toBeNull();
      expect(explicit.filter((e) => e.kind === 'run_unit_final')).toHaveLength(1);
      expect(f.group.unitPlan!.final!.status).toBe('running');
    },
  );

  it('charges observed completion once and retains costs through retries and multiple replans', () => {
    const f = atFinal();
    const m = context(f.state);
    finishFinal(m, f.group.slug, f.attempt.seq, [], 700, 'check failed');
    finishFinal(m, f.group.slug, f.attempt.seq, [], 700, 'duplicate');
    expect(f.group.unitPlan!.final!.spentMs).toBe(700);
    transition(f.state, { kind: 'retry', group: f.group.slug }, 2600);
    finishFinal(m, f.group.slug, f.attempt.seq, [], 300, 'check failed again');
    expect(f.group.unitPlan!.final!.spentMs).toBe(1000);
    const previous = f.group.unitPlan!;
    const snapshot = structuredClone(previous);
    replan(f.group, 'p2');
    expect(f.group.unitPlan!.finalSpentMs).toBe(1000);
    expect(f.group.unitPlan!.final).toBeUndefined();
    expect(f.group.unitPlan!.history[0]!.units).toEqual(snapshot.units);
    expect(f.group.unitPlan!.history[0]!.units).not.toBe(previous.units);
    f.state.run.implementationContinuation!.stepAgentMs = 3100;
    startFinal(m, f.group, f.attempt);
    finishFinal(m, f.group.slug, f.attempt.seq, [], 600, 'new revision failed');
    expect(finalBudgetSpent(f.group.unitPlan)).toBe(1600);
    expect(continuationBudget(f.state, f.group, 2700)).toEqual({
      reserveMs: 1500,
      reason: null,
    });
    startFinal(m, f.group, f.attempt);
    expect(f.group.unitPlan!.final!.reservedMs).toBe(1500);
    finishFinal(m, f.group.slug, f.attempt.seq, [], 0, 'no elapsed time');
    replan(f.group, 'p3');
    expect(f.group.unitPlan!.finalSpentMs).toBe(1600);
    replan(f.group, 'p4');
    expect(f.group.unitPlan!.finalSpentMs).toBe(1600);
    expect(continuationBudget(f.state, f.group, 2800).reserveMs).toBe(1500);
    expect(previous).toEqual(snapshot);
  });

  it('charges lost reservations once across database reopen, interruption and retry', () => {
    const f = atFinal();
    finishFinal(context(f.state), f.group.slug, f.attempt.seq, [], 700, 'failed');
    replan(f.group, 'p2');
    f.state.run.implementationContinuation!.stepAgentMs = 4000;
    startFinal(context(f.state), f.group, f.attempt);
    let store = temporaryStorage();
    const path = String(store.database.prepare('PRAGMA database_list').get()!.file);
    try {
      store.runs.saveRun(f.state);
      store.database.close();
      store = openStorage(path);
      const state = store.runs.loadRun(f.state.run.id)!;
      const group = state.groups[0]!;
      const m = context(state);
      interruptFinalGate(m, group);
      interruptFinalGate(m, group);
      finishFinal(m, group.slug, f.attempt.seq, [], 100, 'late completion');
      expect(group.unitPlan!.finalSpentMs).toBe(700);
      expect(group.unitPlan!.final!.spentMs).toBe(2000);
      expect(finalBudgetSpent(group.unitPlan)).toBe(2700);
      transition(state, { kind: 'retry', group: group.slug }, 2700);
      expect(group.unitPlan!.final!.reservedMs).toBe(1300);
      finishFinal(m, group.slug, f.attempt.seq, [], 400, 'retry failed');
      transition(state, { kind: 'retry', group: group.slug }, 2800);
      expect(group.status).toBe('needs_human');
      expect(finalBudgetSpent(group.unitPlan)).toBe(3100);
      const snapshot = structuredClone(group.unitPlan);
      store.runs.saveRun(state);
      store.database.close();
      store = openStorage(path);
      const loaded = store.runs.loadRun(state.run.id)!;
      const restored = loaded.groups[0]!;
      expect(() => transition(loaded, { kind: 'retry', group: restored.slug }, 2900)).toThrow(
        /failed or cancelled/,
      );
      expect(restored.status).toBe('needs_human');
      expect(restored.unitPlan!.final!.spentMs).toBe(snapshot!.final!.spentMs);
      expect(restored.unitPlan!.history).toEqual(snapshot!.history);
      replan(restored, 'p3');
      expect(restored.unitPlan!.finalSpentMs).toBe(3100);
      expect(continuationBudget(loaded, restored, 3000)).toEqual({
        reserveMs: 0,
        reason: 'step_agent',
      });
      startFinal(context(loaded), restored, restored.attempts.at(-1)!);
      expect(restored.unitPlan!.final).toMatchObject({ status: 'failed', reservedMs: 0 });
      expect(restored.status).toBe('needs_human');
    } finally {
      store.database.close();
    }
  });

  it.each(['paused', 'cancelled', 'replanned'] as const)(
    'conservatively charges an unobserved reservation when %s without mutating old evidence',
    (kind) => {
      const f = atFinal();
      const previous = f.group.unitPlan!;
      const snapshot = structuredClone(previous);
      const reservation = previous.final!.reservedMs;
      if (kind === 'replanned') {
        replan(f.group, 'p2');
        expect(previous).toEqual(snapshot);
      } else {
        if (kind === 'paused') f.state.run.hold = 'paused';
        else f.group.status = 'cancelled';
        projectUnitStatus(context(f.state));
        projectUnitStatus(context(f.state));
        expect(previous.final!.spentMs).toBe(reservation);
        finishFinal(context(f.state), f.group.slug, f.attempt.seq, [], 100, 'late');
        replan(f.group, 'p2');
      }
      expect(f.group.unitPlan!.finalSpentMs).toBe(reservation);
      expect(f.group.unitPlan!.final).toBeUndefined();
      expect(finalBudgetSpent(f.group.unitPlan)).toBe(reservation);
      const history = structuredClone(f.group.unitPlan!.history);
      replan(f.group, 'p3');
      expect(f.group.unitPlan!.finalSpentMs).toBe(reservation);
      expect(f.group.unitPlan!.history.slice(0, history.length)).toEqual(history);
    },
  );
});
