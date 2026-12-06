import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  improvementsApi,
  ImprovementSettingsRefreshError,
} from '../src/shared/api/catalog/improvementsApi.ts';

afterEach(() => vi.unstubAllGlobals());
const response = (value: unknown) =>
  new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('improvement settings HTTP adapter', () => {
  it('announces PUT confirmation before awaiting the authoritative GET', async () => {
    const refresh = Promise.withResolvers<Response>();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ ok: true, revision: 'v2' }))
      .mockImplementationOnce(() => refresh.promise);
    vi.stubGlobal('fetch', fetch);
    const confirmed = vi.fn();
    const saving = improvementsApi().improvementSettingsSet(
      { level: 'global' },
      {},
      'v1',
      undefined,
      confirmed,
    );
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(confirmed).toHaveBeenCalledTimes(1);
    refresh.resolve(response({ revision: 'v2' }));
    await expect(saving).resolves.toMatchObject({ revision: 'v2' });
  });
  it('distinguishes a confirmed write from a failed follow-up read', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ ok: true, revision: 'v2' }))
      .mockRejectedValueOnce(new Error('read offline'));
    vi.stubGlobal('fetch', fetch);
    await expect(
      improvementsApi().improvementSettingsSet({ level: 'global' }, {}, 'v1'),
    ).rejects.toBeInstanceOf(ImprovementSettingsRefreshError);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('uses only global scope even when the panel has a selected project', async () => {
    const fetch = vi.fn(async () => response({ revision: 'v1' }));
    vi.stubGlobal('fetch', fetch);
    await improvementsApi().improvementSettingsGet({ level: 'global' });
    expect(fetch.mock.calls[0]).toEqual([
      '/api/improvements/settings?scope=global',
      { credentials: 'same-origin' },
    ]);
  });

  it('sends the project, version and patch and reloads only after successful write', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ ok: true, revision: 'v2', file: '/repo/swarm.yaml' }))
      .mockResolvedValueOnce(response({ revision: 'v2' }));
    vi.stubGlobal('fetch', fetch);
    const result = await improvementsApi().improvementSettingsSet(
      { level: 'project', repository: '/repo' },
      { mode: 'proposals' },
      'v1',
    );
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({
      scope: 'project',
      repository: '/repo',
      patch: { mode: 'proposals' },
      expectedRevision: 'v1',
    });
    expect(fetch.mock.calls[1]![0]).toBe(
      '/api/improvements/settings?scope=project&repository=%2Frepo',
    );
    expect(result.revision).toBe('v2');
  });

  it.each([
    [{ ok: false, reason: 'conflict', message: 'changed policy' }, 'changed policy'],
    [
      {
        ok: false,
        reason: 'invalid',
        errors: [{ path: 'swarm.improvements.min_roots', message: 'minimum 2' }],
      },
      'swarm.improvements.min_roots: minimum 2',
    ],
  ])('does not report a failed edit as success', async (failure, message) => {
    const fetch = vi.fn(async () => response(failure));
    vi.stubGlobal('fetch', fetch);
    await expect(
      improvementsApi().improvementSettingsSet({ level: 'global' }, { mode: 'off' }, 'v1'),
    ).rejects.toThrow(message as string);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
