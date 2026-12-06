import { afterEach, describe, expect, it, vi } from 'vitest';
import { improvementsApi } from '../src/shared/api/catalog/improvementsApi.ts';
import { improvementSettingsSetSchema } from '../../src/presentation/ipc/contract/improvements/settings.ts';

afterEach(() => vi.unstubAllGlobals());
describe('settings inheritance reset boundary', () => {
  it('transmits exact reset leaves and rereads the same scope after confirmation', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, revision: 'v2', file: '/repo/settings.yaml' })),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ revision: 'v2', raw: {} })));
    vi.stubGlobal('fetch', fetch);
    const next = await improvementsApi().improvementSettingsSet(
      { level: 'project', repository: '/repo' },
      {},
      'v1',
      ['mode', 'analysis.cost'],
    );
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({
      scope: 'project',
      repository: '/repo',
      patch: {},
      expectedRevision: 'v1',
      reset: ['mode', 'analysis.cost'],
    });
    expect(fetch.mock.calls[1]![0]).toBe(
      '/api/improvements/settings?scope=project&repository=%2Frepo',
    );
    expect(next.revision).toBe('v2');
  });
  it.each(['analysis', 'max', '__proto__.mode', 'analysis.cost.extra'])(
    'rejects non-leaf reset %s at the transport boundary',
    (path) => {
      expect(
        improvementSettingsSetSchema.safeParse({
          scope: 'global',
          patch: {},
          expectedRevision: 'v1',
          reset: [path],
        }).success,
      ).toBe(false);
    },
  );
});
