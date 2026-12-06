import { expect, it, vi } from 'vitest';
import { RunChecksService } from '../../../../src/feature/runs/services/verification/checks.ts';
import type { RunChecksDependencies } from '../../../../src/feature/runs/services/verification/checks.ts';
import { observation } from './helpers.ts';

it('reconciles every unfinished in-memory intent before relying on finished-history pagination', async () => {
  const { state, start } = observation();
  state.run.finishedAt = null;
  state.verificationReceipts = ['first', 'second'].map((id) => ({
    ...start,
    id,
    completion: null,
    status: 'running' as const,
    managed: { key: id, deadline: 100_000, ordinal: 1 },
  }));
  const order: string[] = [];
  const deps = {
    states: {
      all: () => [state],
      page: () => {
        order.push('finished-history');
        return { runs: [], next: null };
      },
    },
    execution: {
      reconcile: async (receipt: { id: string }) => {
        order.push(`cleanup:${receipt.id}`);
      },
    },
    verification: {
      interrupt: async (_runId: string, id: string) => {
        order.push(`terminal:${id}`);
      },
    },
    engine: {
      schedule: vi.fn(() => {
        throw new Error('must not dispatch during reconciliation');
      }),
    },
  } as unknown as RunChecksDependencies;
  await new RunChecksService(deps).recover();
  expect(order).toEqual([
    'cleanup:first',
    'terminal:first',
    'cleanup:second',
    'terminal:second',
    'finished-history',
  ]);
  expect(deps.engine.schedule).not.toHaveBeenCalled();
});
