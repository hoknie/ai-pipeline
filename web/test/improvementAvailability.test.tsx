// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from './render.tsx';
import { ImprovementAvailabilityProvider } from '../src/shared/lib/improvements/availability.tsx';
import { ImprovementGate } from '../src/shared/lib/improvements/ImprovementGate.tsx';
import { improvementAvailability } from '../src/shared/api/live/improvementAvailability.ts';
import { settingsGroups } from '../src/shared/lib/nav/settingsGroups.ts';
import { systemApi } from '../src/shared/api/systemApi.ts';

beforeEach(() => improvementAvailability.invalidate());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Screen({ read }: { read: () => void }) {
  useEffect(read, [read]);
  return <p>Protected screen mounted</p>;
}

describe('daemon-confirmed improvement availability', () => {
  it.each([false, undefined, 'true', 1])(
    'fails closed for %s without mounting protected reads',
    async (value) => {
      const read = vi.fn();
      const api = { daemonStatus: vi.fn(async () => ({ improvementsEnabled: value as boolean })) };
      render(
        <ImprovementAvailabilityProvider api={api}>
          <ImprovementGate>
            <Screen read={read} />
          </ImprovementGate>
        </ImprovementAvailabilityProvider>,
      );
      expect(screen.getByText('Checking improvement availability…')).toBeTruthy();
      await screen.findByText(/Improvements are disabled by this daemon/);
      expect(read).not.toHaveBeenCalled();
      expect(screen.getByRole('link', { name: 'Back to tasks' }).getAttribute('href')).toBe(
        '#runs',
      );
    },
  );

  it('distinguishes transport failure, retries explicitly and mounts only after true', async () => {
    const pending = Promise.withResolvers<{ improvementsEnabled: boolean }>();
    const read = vi.fn();
    const api = {
      daemonStatus: vi
        .fn()
        .mockRejectedValueOnce(new Error('offline'))
        .mockImplementationOnce(() => pending.promise),
    };
    render(
      <ImprovementAvailabilityProvider api={api}>
        <ImprovementGate exit="#settings/project/general">
          <Screen read={read} />
        </ImprovementGate>
      </ImprovementAvailabilityProvider>,
    );
    expect((await screen.findByRole('alert')).textContent).toContain('Could not confirm');
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByText('Checking improvement availability…')).toBeTruthy();
    expect(read).not.toHaveBeenCalled();
    await act(async () => pending.resolve({ improvementsEnabled: true }));
    await screen.findByText('Protected screen mounted');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('discards old permission and late replies across disconnect, reconnect and flag disable', async () => {
    const stale = Promise.withResolvers<{ improvementsEnabled: boolean }>();
    const read = vi.fn();
    const api = {
      daemonStatus: vi
        .fn()
        .mockResolvedValueOnce({ improvementsEnabled: true })
        .mockImplementationOnce(() => stale.promise)
        .mockResolvedValue({ improvementsEnabled: false }),
    };
    render(
      <ImprovementAvailabilityProvider api={api}>
        <ImprovementGate>
          <Screen read={read} />
        </ImprovementGate>
      </ImprovementAvailabilityProvider>,
    );
    await screen.findByText('Protected screen mounted');
    act(() => improvementAvailability.invalidate());
    await waitFor(() => expect(api.daemonStatus).toHaveBeenCalledTimes(2));
    act(() => improvementAvailability.invalidate(false));
    expect(screen.queryByText('Protected screen mounted')).toBeNull();
    await act(async () => stale.resolve({ improvementsEnabled: true }));
    expect(screen.queryByText('Protected screen mounted')).toBeNull();
    expect(api.daemonStatus).toHaveBeenCalledTimes(2);
    act(() => improvementAvailability.invalidate());
    await screen.findByText(/Improvements are disabled by this daemon/);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each(['global', 'project'] as const)('hides %s settings until explicitly enabled', (scope) => {
    expect(settingsGroups(scope)).not.toContain('improvements');
    expect(settingsGroups(scope, false)).not.toContain('improvements');
    expect(settingsGroups(scope, true)).toContain('improvements');
    expect(settingsGroups(scope)).toContain('general');
  });

  it('reads daemon-confirmed availability through the existing local/server system endpoint', async () => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ daemon: { improvementsEnabled: true } })),
    );
    vi.stubGlobal('fetch', fetch);
    expect(await systemApi().daemonStatus()).toMatchObject({ improvementsEnabled: true });
    expect(fetch).toHaveBeenCalledWith('/api/system', { credentials: 'same-origin' });
  });
});
