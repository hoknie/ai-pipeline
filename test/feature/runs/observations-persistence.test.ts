import { describe, expect, it } from 'vitest';
import { createRun } from '../../../src/feature/runs/types/index.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { requestSchema } from '../../../src/presentation/ipc/contract/index.ts';
import { temporaryStorage } from '../storage.ts';
import { input } from './unit-plan.helpers.ts';
import { observation } from './verification/helpers.ts';

describe('creation-only observation snapshots and durable reducer watermarks', () => {
  it('captures an explicit detached v1, leaves legacy off and refuses unsupported versions', () => {
    const policy = { v: 1 as const };
    const state = createRun(input({ progressObservations: policy }));
    expect(state.run.progressObservations).toEqual(policy);
    expect(state.run.progressObservations).not.toBe(policy);
    expect(createRun(input()).run.progressObservations).toBeNull();
    const refresh = requestSchema.parse({
      method: 'retry',
      params: { runId: 'r', group: 'g', refreshConfig: true, progressObservations: policy },
    });
    expect(refresh.params).not.toHaveProperty('progressObservations');
    expect(() => createRun(input({ progressObservations: { v: 2 } as never }))).toThrow(
      'progressObservations',
    );
    expect(() =>
      createRun(
        input({ progressObservations: policy, singleUnit: undefined, unitPlan: undefined }),
      ),
    ).toThrow('progressObservations');
    expect(
      requestSchema.safeParse({
        method: 'run',
        params: { repository: '/r', pipeline: 'p', task: 't', progressObservations: { v: 2 } },
      }).success,
    ).toBe(false);
  });
  it('round-trips aggregates and exact watermarks; a new epoch never closes an old span', () => {
    const store = temporaryStorage();
    try {
      const { state, attempt } = observation();
      state.run.progressObservations = { v: 1 };
      const event = {
        kind: 'attempt_observation' as const,
        group: 'group-1',
        seq: attempt.seq,
        stamp: {
          epoch: 'one',
          at: 10,
          fact: {
            v: 1 as const,
            parser: 1 as const,
            source: 'daemon' as const,
            ordinal: 1,
            kind: 'process' as const,
            boundary: 'begin' as const,
          },
        },
      };
      transition(state, event, 2000);
      store.runs.saveRun(state);
      const restored = store.runs.loadRun(state.run.id)!;
      const kept = restored.groups[0]!.attempts.find((a) => a.seq === attempt.seq)!;
      expect(restored.run.progressObservations).toEqual({ v: 1 });
      expect(kept.observations).toEqual(attempt.observations);
      transition(restored, event, 2001);
      expect(kept.observations!.events).toHaveLength(1);
      transition(
        restored,
        {
          ...event,
          stamp: {
            ...event.stamp,
            epoch: 'two',
            at: 1,
            fact: { ...event.stamp.fact, boundary: 'end' },
          },
        },
        2002,
      );
      expect(kept.observations!.coverage).toBe('partial');
      expect(kept.observations!.durations.process).toBe(0);
      expect(kept.observations!.gaps).toBeGreaterThan(0);
      store.runs.saveRun(restored);
      expect(
        store.runs.loadRun(state.run.id)!.groups[0]!.attempts.find((a) => a.seq === attempt.seq)!
          .observations,
      ).toEqual(kept.observations);
    } finally {
      store.database.close();
    }
  });
});
