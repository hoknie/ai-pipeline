import { expect, it, vi } from 'vitest';
import { improvementHandlers } from '../../../src/presentation/ipc/handlers/improvements/handlers.ts';
import { handle } from '../../../src/presentation/ipc/handlers/table.ts';
import { parseRequest } from '../../../src/presentation/ipc/contract/index.ts';
import type { IpcContext } from '../../../src/presentation/ipc/handlers/types.ts';

function fixture() {
  const pauseCurrent = vi.fn();
  const cancelCurrent = vi.fn(async () => ['visible', 'hidden', 'unknown']);
  const can = vi.fn(
    (_actor: unknown, _action: string, _resource: { repository?: string; pipeline?: string }) =>
      true,
  );
  const context = {
    actor: { kind: 'user', user: { id: 'operator' } },
    log: vi.fn(),
    services: {
      improvementsEnabled: true,
      now: () => 1,
      config: { serverSettings: () => ({ enabled: true }) },
      registry: { resolve: async () => '/repo', entry: () => undefined },
      access: { can },
      audit: { record: vi.fn() },
      tags: { of: () => [] },
      runs: {
        states: {
          metadata: (id: string) =>
            id === 'unknown'
              ? null
              : { repository: '/repo', pipeline: id, author: 'operator', tags: [] },
        },
      },
      improvements: {
        state: {
          show: () => ({
            state: { repository: '/repo', pipeline: 'protected', id: 'i', rev: 1, entities: [] },
          }),
          pauseCurrent,
        },
        probes: { cancelCurrent },
      },
    },
  } as unknown as IpcContext;
  return { context, can, pauseCurrent, cancelCurrent };
}

it.each(['improvement_pause', 'improvement_cancel'] as const)(
  '%s checks the current pipeline despite repository-level permission',
  async (method) => {
    for (const deniedAction of ['project.read', 'improvement.cancel']) {
      const f = fixture();
      f.can.mockImplementation(
        (_actor, action, resource) =>
          !(action === deniedAction && resource.pipeline === 'protected'),
      );
      const parsed = parseRequest(
        JSON.stringify({
          id: 1,
          method,
          params: { repository: '/repo', id: 'i', expectedRevision: 1 },
        }),
      );
      if (!('request' in parsed)) throw new Error('invalid fixture');
      await expect(handle(parsed.request, f.context)).rejects.toThrow('access denied');
      expect(f.pauseCurrent).not.toHaveBeenCalled();
      expect(f.cancelCurrent).not.toHaveBeenCalled();
    }
  },
);

it('keeps cancellation effects but returns only readable stopped child runs', async () => {
  const f = fixture();
  f.can.mockImplementation(
    (_actor, action, resource) => action !== 'run.read' || resource.pipeline !== 'hidden',
  );
  expect(
    await improvementHandlers.improvement_cancel({ repository: '/repo', id: 'i' }, f.context),
  ).toEqual({ cancelled: true, stoppedRuns: ['visible'] });
  expect(f.cancelCurrent).toHaveBeenCalledExactlyOnceWith(
    { repository: '/repo', id: 'i', expectedRevision: undefined },
    'cancel:i',
    { code: 'cancelled_by_operator' },
  );
});

it('permits controls on an authorized pipeline', async () => {
  const f = fixture();
  await expect(
    improvementHandlers.improvement_pause(
      { repository: '/repo', id: 'i', expectedRevision: 1 },
      f.context,
    ),
  ).resolves.toEqual({ paused: true });
  expect(f.pauseCurrent).toHaveBeenCalledOnce();
  await expect(
    improvementHandlers.improvement_cancel({ repository: '/repo', id: 'i' }, f.context),
  ).resolves.toMatchObject({ cancelled: true, stoppedRuns: ['visible', 'hidden'] });
});
