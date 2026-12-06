import { expect, it, vi } from 'vitest';
import { improvementResearchRoutes } from '../../../src/presentation/web/routes/improvements/research.ts';
import type { RouteKit } from '../../../src/presentation/web/routes/types.ts';
import { handle } from '../../../src/presentation/ipc/handlers/table.ts';
import { parseRequest } from '../../../src/presentation/ipc/contract/index.ts';
import type { IpcContext } from '../../../src/presentation/ipc/handlers/types.ts';

it('checks authenticated project control permissions before a pause or cancel mutation', async () => {
  const pauseCurrent = vi.fn();
  const cancelCurrent = vi.fn();
  const context = {
    actor: { kind: 'user', user: { id: 'viewer' } },
    log: vi.fn(),
    services: {
      config: { serverSettings: () => ({ enabled: true }) },
      registry: { resolve: async () => '/repo', pathOf: () => '/repo', entry: () => undefined },
      access: { can: (_actor: unknown, action: string) => action !== 'improvement.cancel' },
      audit: { record: vi.fn() },
      now: () => 1,
      improvements: { state: { pauseCurrent, cancelCurrent } },
    },
  } as unknown as IpcContext;
  for (const method of ['improvement_pause', 'improvement_cancel']) {
    const parsed = parseRequest(
      JSON.stringify({
        id: 1,
        method,
        params: { repository: '/repo', id: 'i', expectedRevision: 1 },
      }),
    );
    if (!('request' in parsed)) throw new Error('invalid fixture');
    await expect(handle(parsed.request, context)).rejects.toThrow('access denied');
    await expect(handle(parsed.request, { ...context, actor: { kind: 'local' } })).rejects.toThrow(
      'authenticated user required',
    );
  }
  expect(pauseCurrent).not.toHaveBeenCalled();
  expect(cancelCurrent).not.toHaveBeenCalled();
});

it('routes strict research reads and narrow commands without swallowing daemon conflicts', async () => {
  const call = vi.fn(async () => ({ saved: true }));
  const routes = improvementResearchRoutes({ call } as unknown as RouteKit);
  const invoke = (verb: string, path: string, body: unknown = {}) => {
    const url = new URL(path, 'http://localhost');
    const route = routes.find((r) => r.method === verb && r.pattern.test(url.pathname))!;
    return route.handle(route.pattern.exec(url.pathname)!, body, '/ignored', url.searchParams);
  };
  await invoke(
    'GET',
    '/api/improvements/research?repository=%2Fproject&updatedFrom=10&updatedTo=20&limit=1&sourceTaskId=q',
  );
  expect(call).toHaveBeenLastCalledWith('improvement_list', {
    repository: '/project',
    updatedFrom: 10,
    updatedTo: 20,
    limit: 1,
    sourceTaskId: 'q',
  });
  await invoke('GET', '/api/improvements/research/detail?repository=%2Fother&id=i');
  expect(call).toHaveBeenLastCalledWith('improvement_show', { repository: '/other', id: 'i' });
  expect(() =>
    invoke('GET', '/api/improvements/research?repository=p&updatedFrom=20&updatedTo=10'),
  ).toThrow();
  expect(() =>
    invoke('POST', '/api/improvements/research/pause', {
      repository: '/project',
      id: 'i',
      stage: 'accepted',
    }),
  ).toThrow();
  call.mockRejectedValueOnce(new Error('Improvement revision conflict'));
  await expect(
    invoke('POST', '/api/improvements/research/pause', {
      repository: '/project',
      id: 'i',
      expectedRevision: 2,
    }),
  ).rejects.toThrow('revision conflict');
  call.mockRejectedValueOnce(new Error('access denied'));
  await expect(
    invoke('POST', '/api/improvements/research/cancel', { repository: '/project', id: 'i' }),
  ).rejects.toThrow('access denied');
});
