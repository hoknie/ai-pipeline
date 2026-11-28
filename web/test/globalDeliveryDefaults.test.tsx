// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

import { useGlobalDeliveryDefaults } from '../src/features/queue/form/useTargetQueue.ts';
import type { Api } from '../src/shared/api/api.ts';
import type { ConfigEditorResponse } from '../src/shared/api/types.ts';

afterEach(cleanup);

const config = (mode: string, auto: boolean) =>
  ({
    settings: [
      { path: 'delivery.mode', value: mode },
      { path: 'delivery.auto', value: auto },
    ],
  }) as ConfigEditorResponse;

it('loads merged defaults for the selected project and ignores a late previous response', async () => {
  let resolveFirst!: (value: ConfigEditorResponse) => void;
  const first = {
    config: vi.fn(
      () =>
        new Promise<ConfigEditorResponse>((resolve) => {
          resolveFirst = resolve;
        }),
    ),
  } as unknown as Api;
  const second = { config: vi.fn(async () => config('commit', true)) } as unknown as Api;
  const { result, rerender } = renderHook(
    ({ api, target, enabled }) => useGlobalDeliveryDefaults(api, target, enabled),
    { initialProps: { api: first, target: 'first', enabled: true } },
  );
  rerender({ api: second, target: 'second', enabled: true });
  await waitFor(() =>
    expect(result.current).toEqual({ deliveryMode: 'commit', autoDeliver: true }),
  );
  resolveFirst(config('worktree', false));
  await waitFor(() => expect(result.current?.deliveryMode).toBe('commit'));
  rerender({ api: second, target: 'second', enabled: false });
  expect(result.current).toBeNull();
});
