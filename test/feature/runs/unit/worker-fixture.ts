import { vi } from 'vitest';
import { singleUnitScope, type UnitScope } from '../../../../src/feature/runs/types/index.ts';
import { workerEvent } from '../../../../src/feature/runs/services/requests/worker.ts';
import { observation } from '../verification/helpers.ts';

export function workerFixture() {
  const { state, attempt } = observation();
  const group = state.groups[0]!;
  const descriptor = {
    v: 1 as const,
    stepId: attempt.stepId,
    unitId: 'parser',
    planRevision: 'p7',
    unitRevision: 'u3',
    inputRev: 'i9',
    budgetMs: 10_000,
  };
  state.run.singleUnit = descriptor;
  group.singleUnit = {
    ...descriptor,
    spentMs: 0,
    admissions: [
      {
        admissionId: 'admission-1',
        attemptSeq: attempt.seq,
        generation: attempt.generation,
        elapsedMs: 0,
        revoked: false,
        exited: false,
        spawned: true,
      },
    ],
  };
  const scope = singleUnitScope(state, group, attempt)!;
  const apply = vi.fn(async () => {});
  const effects = {
    attemptFor: vi.fn((token: string) =>
      token === 'live-token'
        ? { run: state.run.id, group: group.slug, seq: attempt.seq }
        : undefined,
    ),
  };
  const engine = { serial: async <T>(work: () => Promise<T>) => work(), apply };
  const states = { get: () => state, lookup: () => state };
  const dependencies = { effects, engine, states };
  const report = (header: UnitScope | undefined, token = 'live-token') =>
    workerEvent(
      dependencies as never,
      token,
      () => ({ kind: 'title_set', title: 'changed' }),
      header,
    );
  return { state, group, attempt, scope, apply, dependencies, report };
}
