import { expect, it, vi } from 'vitest';
import { createLifecycle } from '../../src/app/lifecycle.ts';
import type { DaemonServices } from '../../src/presentation/ipc/services.ts';
import type { Database } from '../../src/platform/sqlite/index.ts';

it('failed managed-tree reconciliation does not skip independent shutdown owners', async () => {
  const order: string[] = [];
  const stop = (name: string) =>
    vi.fn(() => {
      order.push(name);
    });
  const services = {
    improvementsEnabled: true,
    runs: {
      engine: { halt: stop('halt'), drain: stop('agents') },
      checks: {
        stop: vi.fn(async () => {
          order.push('checks');
          throw new Error('owner unavailable');
        }),
      },
    },
    improvements: { discovery: { stop: stop('discovery') } },
    notifications: {
      channels: { stop: stop('channels') },
      dispatcher: { stop: stop('dispatcher') },
    },
    network: { stop: stop('network') },
    processes: { stop: stop('processes') },
  } as unknown as DaemonServices;
  const database = { close: stop('database') } as unknown as Database;
  const lifecycle = createLifecycle(services, database, () => {});
  await expect(lifecycle.stop()).rejects.toThrow('daemon cleanup failed');
  expect(order).toEqual([
    'halt',
    'checks',
    'discovery',
    'channels',
    'dispatcher',
    'network',
    'processes',
    'agents',
    'database',
  ]);
});
