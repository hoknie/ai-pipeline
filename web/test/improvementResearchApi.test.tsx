import { afterEach, expect, it, vi } from 'vitest';
import { improvementResearchApi } from '../src/shared/api/catalog/improvementResearchApi.ts';

afterEach(() => vi.unstubAllGlobals());
const response = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });

it('serializes scoped filters and rereads a mutation instead of manufacturing detail', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(response({ total: 0 }))
    .mockResolvedValueOnce(response({ paused: true }))
    .mockResolvedValueOnce(response({ state: { stage: 'paused' } }));
  vi.stubGlobal('fetch', fetch);
  const api = improvementResearchApi();
  await api.improvementList({
    repository: '/repo',
    updatedFrom: 10,
    updatedTo: 20,
    sourceTaskId: 'q',
    offset: 2,
  });
  expect(fetch.mock.calls[0]![0]).toBe(
    '/api/improvements/research?repository=%2Frepo&updatedFrom=10&updatedTo=20&sourceTaskId=q&offset=2',
  );
  expect(await api.improvementPause('/repo', 'i', 2)).toEqual({ state: { stage: 'paused' } });
  expect(JSON.parse(fetch.mock.calls[1]![1].body)).toEqual({
    repository: '/repo',
    id: 'i',
    expectedRevision: 2,
  });
  expect(fetch.mock.calls[2]![0]).toBe('/api/improvements/research/detail?repository=%2Frepo&id=i');
});

it.each([403, 404, 409])('does not reread or report success after HTTP %s', async (status) => {
  const fetch = vi.fn(async () => response({ error: 'command refused' }, status));
  vi.stubGlobal('fetch', fetch);
  await expect(improvementResearchApi().improvementCancel('/other', 'i', 4)).rejects.toThrow(
    'command refused',
  );
  expect(fetch).toHaveBeenCalledOnce();
});
