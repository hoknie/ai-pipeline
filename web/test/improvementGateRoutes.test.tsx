// @vitest-environment jsdom
import i18next from 'i18next';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from './render.tsx';
import { App } from '../src/app/App.tsx';
import { improvementAvailability } from '../src/shared/api/live/improvementAvailability.ts';
import { fakeApi, FakeSocket, openFake, runView } from './fixtures.ts';
import type { ImprovementSettingsView } from '../../src/feature/swarm-config/types/improvements/index.ts';

function policyView(): ImprovementSettingsView {
  const budget = {
    cost: 0,
    tokens: 0,
    per_attempt_cost: 0,
    per_attempt_tokens: 0,
    attempts: 1,
    timeout: 60,
    concurrency: 1,
  };
  return {
    raw: {},
    global: {},
    project: {},
    revision: 'file-v1',
    origins: {},
    reason: { code: 'project_opt_in_required' },
    effective: {
      mode: 'off',
      scope: { level: 'project', repository: '/repo' },
      revision: 'policy-v1',
      origins: {},
      unavailableReason: { code: 'project_opt_in_required' },
      history_window: 86400,
      min_roots: 2,
      analysis_period: 3600,
      cooldown: 3600,
      agent: null,
      provider: null,
      model: null,
      projects: [],
      pipelines: [],
      changes: [],
      limits: {
        analysis: budget,
        generation: budget,
        probes: { per_root: 12, per_experiment: 12, per_window: 24, concurrency: 1 },
      },
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  improvementAvailability.invalidate();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function show(hash: string, enabled: boolean | undefined = false) {
  window.history.replaceState(null, '', `/${hash}`);
  const api = fakeApi({ daemonStatus: vi.fn(async () => ({ improvementsEnabled: enabled })) });
  render(<App api={api} openStream={openFake} />);
  return api;
}

function expectNoReads(api: ReturnType<typeof fakeApi>) {
  for (const read of [
    api.improvementList,
    api.improvementShow,
    api.improvementSettingsGet,
    api.improvementDecisionPreview,
    api.improvementDecisionHistory,
    api.improvementDecisionPending,
  ]) {
    expect(read).not.toHaveBeenCalled();
  }
}

describe('improvement entry points and saved routes', () => {
  it.each([
    ['#improvements', '#runs'],
    ['#improvements/saved?project=%2Frepo', '#runs'],
    ['#settings/global/improvements', '#settings/global/general'],
    ['#settings/project/improvements', '#settings/project/general'],
  ])('closes %s before mounting on load and when disabled', async (hash, exit) => {
    const api = show(hash!);
    expect(screen.getByText('Checking improvement availability…')).toBeTruthy();
    expectNoReads(api);
    await screen.findByText(/Improvements are disabled by this daemon/);
    expectNoReads(api);
    expect(document.querySelector('a[href*="improvements"]')).toBeNull();
    expect(
      screen.getByRole('link', { name: /Back to (tasks|ordinary settings)/ }).getAttribute('href'),
    ).toBe(exit);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('guards a saved browser confirmation and older daemon responses', async () => {
    const api = show('?improvementConfirmation=saved#runs', undefined);
    await screen.findByText(/Improvements are disabled by this daemon/);
    expectNoReads(api);
    expect(screen.queryByRole('button', { name: 'Confirm this operation' })).toBeNull();
  });

  it('keeps the ordinary source run usable without offering the experiment', async () => {
    const run = runView({ title: 'Ordinary source task' });
    const api = show('#runs/run1');
    api.runs = vi.fn(async () => [run]);
    api.run = vi.fn(async () => run);
    await act(async () => {
      FakeSocket.last!.open();
      FakeSocket.last!.send({ event: 'snapshot', seq: 1, runs: [run], repositories: [] });
    });
    await waitFor(() =>
      expect(document.querySelector('h1 span[title]')?.textContent).toContain(run.title),
    );
    expect(document.querySelector('a[href*="improvements"]')).toBeNull();
    expectNoReads(api);
  });

  it('shows no mobile entry when disabled and restores it only on confirmed enablement', async () => {
    const media = window.matchMedia;
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      ...media(query),
      matches: false,
    }));
    const api = show('#runs');
    await waitFor(() => expect(api.daemonStatus).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: i18next.t('nav.menu') }));
    expect(document.querySelector('a[href="#improvements"]')).toBeNull();
    api.daemonStatus = vi.fn(async () => ({ improvementsEnabled: true }));
    act(() => improvementAvailability.invalidate());
    await waitFor(() => expect(document.querySelector('a[href="#improvements"]')).not.toBeNull());
  });

  it.each(['global', 'project'])(
    'links enabled %s settings to the selected project without path input',
    async (scope) => {
      const api = show(`#settings/${scope}/improvements`, true);
      await waitFor(() =>
        expect(document.querySelector('a[href="#improvements?project=%2Frepo"]')).not.toBeNull(),
      );
      expect(api.improvementSettingsGet).toHaveBeenCalledWith(
        expect.objectContaining({ level: scope }),
      );
      expect(screen.queryByRole('textbox', { name: 'Proposal project' })).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Proposal ID' })).toBeNull();
    },
  );

  it('invalidates visible history on socket loss and rechecks the new daemon on reconnect', async () => {
    const api = show('#improvements?project=%2Frepo', true);
    await waitFor(() => expect(api.improvementList).toHaveBeenCalled());
    const socket = FakeSocket.last!;
    api.daemonStatus = vi.fn(async () => ({ improvementsEnabled: false }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => socket.fail());
    expect(screen.getByText('Checking improvement availability…')).toBeTruthy();
    const reads = vi.mocked(api.improvementList).mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    vi.useRealTimers();
    await act(async () => FakeSocket.last!.open());
    await screen.findByText(/Improvements are disabled by this daemon/);
    expect(api.improvementList).toHaveBeenCalledTimes(reads);
    expect(document.querySelector('a[href*="improvements"]')).toBeNull();
  });

  it('rechecks a restarted daemon snapshot even when the browser socket stays open', async () => {
    const api = show('#improvements?project=%2Frepo', true);
    await act(async () => FakeSocket.last!.open());
    await waitFor(() => expect(api.improvementList).toHaveBeenCalled());
    const socket = FakeSocket.last!;
    api.daemonStatus = vi.fn(async () => ({ improvementsEnabled: false }));
    const reads = vi.mocked(api.improvementList).mock.calls.length;
    await act(async () => socket.send({ event: 'snapshot', runs: [], repositories: [] }));
    await screen.findByText(/Improvements are disabled by this daemon/);
    expect(FakeSocket.last).toBe(socket);
    expect(socket.closed).toBe(false);
    expect(api.daemonStatus).toHaveBeenCalledTimes(1);
    expect(api.improvementList).toHaveBeenCalledTimes(reads);
    expect(document.querySelector('a[href*="improvements"]')).toBeNull();
  });

  it.each(['off', 'error'])(
    'keeps a settings draft through repeated true HTTP polls and closes on %s',
    async (failure) => {
      window.history.replaceState(null, '', '/#settings/project/improvements');
      const api = fakeApi({
        daemonStatus: vi.fn(async () => ({ improvementsEnabled: true })),
        improvementSettingsGet: vi.fn(async () => policyView()),
      });
      render(<App api={api} openStream={openFake} />);
      await act(async () => {
        FakeSocket.last!.open();
        FakeSocket.last!.send({ event: 'snapshot', runs: [runView()], repositories: [] });
      });
      await waitFor(() => expect(document.querySelector('#policy-history_window')).not.toBeNull());
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      act(() => FakeSocket.last!.fail());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      const input = document.querySelector<HTMLInputElement>('#policy-history_window')!;
      fireEvent.change(input, { target: { value: '12345' } });
      const before = vi.mocked(api.daemonStatus).mock.calls.length;
      for (let index = 0; index < 3; index++) {
        // A failed WebSocket retry must not revoke a working HTTP session either.
        act(() => FakeSocket.last!.fail());
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(document.querySelector('#policy-history_window')).toBe(input);
        expect(input.value).toBe('12345');
      }
      expect(vi.mocked(api.daemonStatus).mock.calls.length).toBeGreaterThanOrEqual(before + 3);
      expect(api.improvementSettingsSet).not.toHaveBeenCalled();
      // Each reply takes longer than the 3s poll interval. Ticks must not cancel it
      // or start overlapping requests that can keep the old permission forever.
      api.daemonStatus = vi.fn(
        () =>
          new Promise<{ improvementsEnabled: boolean }>((resolve, reject) => {
            setTimeout(() => {
              if (failure === 'off') resolve({ improvementsEnabled: false });
              else reject(new Error('HTTP 503'));
            }, 4000);
          }),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(api.daemonStatus).toHaveBeenCalledTimes(1);
      expect(document.querySelector('#policy-history_window')).toBe(input);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(api.daemonStatus).toHaveBeenCalledTimes(1);
      expect(input.value).toBe('12345');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(document.querySelector('#policy-history_window')).toBeNull();
      expect(document.querySelector('a[href*="improvements"]')).toBeNull();
      expect(
        screen.getByText(failure === 'off' ? /Improvements are disabled/ : /Could not confirm/),
      ).toBeTruthy();
    },
  );

  it('rechecks daemon availability on every fallback poll, not only the first one', async () => {
    const api = show('#improvements?project=%2Frepo', true);
    await act(async () => FakeSocket.last!.open());
    await waitFor(() => expect(api.improvementList).toHaveBeenCalled());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    act(() => FakeSocket.last!.fail());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    const calls = vi.mocked(api.daemonStatus).mock.calls.length;
    api.daemonStatus = vi.fn(async () => ({ improvementsEnabled: false }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    vi.useRealTimers();
    await screen.findByText(/Improvements are disabled by this daemon/);
    expect(calls).toBeGreaterThan(1);
    expect(api.daemonStatus).toHaveBeenCalledTimes(1);
    expect(document.querySelector('a[href*="improvements"]')).toBeNull();
  });
});
