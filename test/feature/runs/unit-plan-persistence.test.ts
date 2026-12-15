import { describe, expect, it } from 'vitest';

import { addItem, emptyQueue } from '../../../src/feature/queue/types/index.ts';
import { createRun, type SingleUnitState } from '../../../src/feature/runs/types/index.ts';
import type { UnitPlanState } from '../../../src/feature/runs/types/unit-plan/model.ts';
import { openStorage, temporaryStorage, type Storage } from '../storage.ts';
import { input, revision } from './unit-plan.helpers.ts';

function databaseFile(store: Storage): string {
  return String(store.database.prepare('PRAGMA database_list').get()!.file);
}

function assignment(index: number): SingleUnitState {
  const id = ['first', 'second', 'third'][index]!;
  return {
    v: 1,
    stepId: 'code',
    unitId: id,
    planRevision: 'p2',
    unitRevision: `${id}-1`,
    inputRev: `input-${index}`,
    budgetMs: 4000,
    spentMs: 500 + index,
    continuation: { firstAdmittedAt: 2000 + index, continuations: 1, intentSeq: 2 },
    admissions: [
      {
        admissionId: `admission-${id}-1`,
        attemptSeq: index * 2 + 1,
        generation: 1,
        elapsedMs: 300,
        reservedMs: 2000,
        revoked: true,
        exited: true,
        runtimeExited: true,
        spawned: true,
        observedSessionId: `session-${id}-1`,
        tokenUsageKnown: true,
        finalTokens: 120,
      },
      {
        admissionId: `admission-${id}-2`,
        attemptSeq: index * 2 + 2,
        generation: 1,
        elapsedMs: 200 + index,
        revoked: true,
        exited: true,
        runtimeExited: true,
        spawned: true,
        observedSessionId: `session-${id}-2`,
        tokenUsageKnown: true,
        finalTokens: 80,
      },
    ],
  };
}

describe('unit-plan SQLite persistence', () => {
  it('round-trips the queue creation opt-in without turning it into a single unit', () => {
    let store = temporaryStorage();
    const path = databaseFile(store);
    try {
      const request = input();
      const queue = emptyQueue(request.repository, 1000);
      const item = addItem(
        queue,
        {
          pipeline: request.pipeline,
          task: 'Three parts',
          unitPlan: request.unitPlan,
          implementationContinuation: request.implementationContinuation,
        },
        'planned-item',
        1000,
      );
      const expected = structuredClone(item);
      store.queues.saveQueue(queue);
      for (let boundary = 0; boundary < 3; boundary += 1) {
        store.database.close();
        store = openStorage(path);
        const loaded = store.queues.loadQueue(request.repository)!;
        expect(loaded.items).toEqual([expected]);
        expect(loaded.items[0]!.singleUnit).toBeUndefined();
        expect(loaded.items[0]!.unitPlan).toEqual({ v: 1, stepId: 'code' });
        store.queues.saveQueue(loaded);
      }
    } finally {
      store.database.close();
    }
  });

  it('preserves three parts, superseded history, handoffs and independent admission wallets across three reopens', () => {
    let store = temporaryStorage();
    const path = databaseFile(store);
    try {
      let state = createRun(input());
      const original = revision(state);
      const current = { ...structuredClone(original), revision: 'p2', parentRevision: 'p1' };
      const history: UnitPlanState['history'] = [
        {
          revision: original,
          units: original.units.map((unit) => ({
            unitId: unit.id,
            status: 'planned',
            criteria: unit.criteria,
          })),
        },
      ];
      state.groups[0]!.unitPlan = {
        revision: current,
        cursor: 0,
        units: current.units.map((unit) => ({
          unitId: unit.id,
          status: 'planned',
          criteria: unit.criteria,
        })),
        history: structuredClone(history),
        assignments: [],
      };
      for (let boundary = 0; boundary < 3; boundary += 1) {
        const group = state.groups[0]!;
        const plan = group.unitPlan!;
        const accepted = assignment(boundary);
        plan.assignments.push(accepted);
        plan.units[boundary]!.status = 'accepted';
        plan.units[boundary]!.handoff = {
          seq: accepted.admissions.at(-1)!.attemptSeq,
          revision: 'p2',
          receiptIds: [`target-${accepted.unitId}`],
        };
        plan.cursor = boundary + 1;
        group.singleUnit = structuredClone(accepted);
        if (boundary === 2)
          plan.final = {
            status: 'passed',
            attempt: 1,
            startedAt: 3000,
            reservedMs: 2000,
            spentMs: 750,
            receiptIds: ['final-gate'],
          };
        const expected = structuredClone(group);
        store.runs.saveRun(state);
        store.database.close();
        store = openStorage(path);
        state = store.runs.loadRun(state.run.id)!;
        expect(state.groups[0]).toEqual(expected);
        expect(state.run.unitPlan).toEqual({ v: 1, stepId: 'code' });
        expect(state.run.singleUnit).toBeNull();
        expect(state.run.implementationContinuation).toEqual(input().implementationContinuation);
        expect(state.run.continuationEnvelope).toEqual({ version: 1 });
        expect(state.groups[0]!.unitPlan!.history).toEqual(history);
        expect(state.groups[0]!.unitPlan!.assignments).toEqual(
          Array.from({ length: boundary + 1 }, (_, index) => assignment(index)),
        );
      }
      expect(state.groups[0]!.unitPlan!.units.map((unit) => unit.status)).toEqual([
        'accepted',
        'accepted',
        'accepted',
      ]);
    } finally {
      store.database.close();
    }
  });

  it('does not infer opt-ins for historical NULL snapshots from a newer stored configuration', () => {
    let store = temporaryStorage();
    const path = databaseFile(store);
    try {
      const state = createRun(
        input({ unitPlan: undefined, implementationContinuation: undefined }),
      );
      store.runs.saveRun(state);
      const queue = emptyQueue('/repo', 1000);
      addItem(queue, { pipeline: 'feature', task: 'Legacy task' }, 'legacy-item', 1000);
      store.queues.saveQueue(queue);
      store.database.exec(`
        UPDATE runs SET unit_plan_json = NULL, single_unit_json = NULL,
          implementation_continuation_json = NULL, continuation_envelope_json = NULL,
          verification_policy_json = NULL;
        UPDATE groups SET unit_plan_json = NULL, single_unit_json = NULL;
        UPDATE queue_items SET unit_plan_json = NULL, single_unit_json = NULL,
          implementation_continuation_json = NULL;
      `);
      for (let boundary = 0; boundary < 3; boundary += 1) {
        store.database.close();
        store = openStorage(path);
        const loaded = store.runs.loadRun(state.run.id)!;
        expect(loaded.run.unitPlan).toBeNull();
        expect(loaded.run.singleUnit).toBeNull();
        expect(loaded.run.implementationContinuation).toBeNull();
        expect(loaded.run.continuationEnvelope).toBeNull();
        expect(loaded.run.verificationPolicy).toBeNull();
        expect(loaded.groups[0]!.unitPlan).toBeUndefined();
        expect(loaded.groups[0]!.singleUnit).toBeUndefined();
        const restoredQueue = store.queues.loadQueue('/repo')!;
        expect(restoredQueue.items[0]!.unitPlan).toBeUndefined();
        expect(restoredQueue.items[0]!.singleUnit).toBeUndefined();
        expect(restoredQueue.items[0]!.implementationContinuation).toBeUndefined();
        store.runs.saveRun(loaded);
        store.queues.saveQueue(restoredQueue);
      }
    } finally {
      store.database.close();
    }
  });
});
