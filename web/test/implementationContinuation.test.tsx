// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render as renderApp } from '@testing-library/react';
import { App } from '../src/app/App.tsx';
import { ImplementationContinuation } from '../src/features/runs/group/screen/ImplementationContinuation.tsx';
import { useGroupView } from '../src/features/runs/group/screen/useGroupParts.ts';
import { useRunNavigation } from '../src/features/runs/page/useRunNavigation.ts';
import { liveTopics } from '../src/shared/api/live/topics.ts';
import { runActionsApi } from '../src/shared/api/runActionsApi.ts';
import type { GroupView } from '../src/shared/api/types.ts';
import { FakeSocket, fakeApi, groupRow, groupView, openFake, runView } from './fixtures.ts';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from './render.tsx';

beforeEach(() => {
  window.location.hash = '';
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function recovery(overrides: Partial<NonNullable<GroupView['implementationContinuation']>> = {}) {
  return groupView({
    implementationContinuation: {
      state: 'ready',
      attemptSeq: 1,
      reason: 'ready_to_continue',
      automatic: false,
      canContinue: true,
      ...overrides,
    },
    singleUnit: {
      v: 1,
      stepId: 'code',
      unitId: 'parser',
      planRevision: 'p7',
      unitRevision: 'u3',
      inputRev: 'i9',
      budgetMs: 5000,
      owner: null,
      limitMs: 5000,
      spentMs: 2000,
      remainingMs: 3000,
    },
  });
}

function mount(view = recovery(), retry = vi.fn(async () => {})) {
  window.location.hash = '#runs/run1/login';
  const api = fakeApi({ group: vi.fn(async () => view), retry });
  // App owns its providers and Toaster; the component helper would add a second Toaster.
  renderApp(<App api={api} openStream={openFake} />);
  act(() =>
    FakeSocket.last!.send({
      event: 'snapshot',
      seq: 1,
      runs: [runView({ groups: [groupRow({ status: 'failed' })] })],
    }),
  );
  return api;
}

describe('selected group implementation continuation', () => {
  it('puts the selected row group in the narrow reloadable route', () => {
    const onRoute = vi.fn();
    const run = runView({ groups: [groupRow()] });
    const { result } = renderHook(() =>
      useRunNavigation({
        route: { view: 'runs', run: null, group: null, step: null, tab: null },
        onRoute,
        wide: false,
        shown: [run],
        run: null,
      }),
    );
    act(() => result.current.select(run.id, null));
    expect(onRoute).toHaveBeenCalledWith({
      view: 'runs',
      run: run.id,
      group: run.groups[0]!.slug,
      step: null,
      tab: null,
    });
    expect(result.current.screen).toBe('detail');
  });
  it('serializes explicit Continue independently of ordinary Retry in the web API', async () => {
    const request = vi.fn(
      async (_path: RequestInfo | URL, _init?: RequestInit) => new Response('{}', { status: 200 }),
    );
    vi.stubGlobal('fetch', request);
    const api = runActionsApi();
    await api.retry('run1', 'login');
    expect(request.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: '{}' });
    await api.retry('run1', 'login', { continueImplementation: true, attemptSeq: 7 });
    expect(request.mock.calls[1]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ attemptSeq: 7, continueImplementation: true }),
    });
    await api.retry('run1', 'login', { refreshConfig: true });
    expect(request.mock.calls[2]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ refreshConfig: true }),
    });
  });
  it('has no empty block for legacy or an uninterrupted attempt', () => {
    render(
      <ImplementationContinuation view={groupView()} busy={false} allowed onContinue={vi.fn()} />,
    );
    expect(screen.queryByRole('region', { name: 'Implementation recovery' })).toBeNull();
  });

  it.each(['waiting_exit', 'recovering', 'stopped'] as const)(
    'never offers force/Continue in %s, even with a stale capability',
    (state) => {
      const onContinue = vi.fn();
      render(
        <ImplementationContinuation
          view={recovery({ state })}
          busy={false}
          allowed
          onContinue={onContinue}
        />,
      );
      expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
      expect(onContinue).not.toHaveBeenCalled();
    },
  );

  it('shows the barrier and known agent budget without calling waiting agent work', () => {
    render(
      <ImplementationContinuation
        view={recovery({ state: 'waiting_exit', canContinue: false })}
        busy={false}
        allowed
      />,
    );
    const block = screen.getByRole('region', { name: 'Implementation recovery' });
    expect(block.textContent).toContain('Waiting for confirmed exit');
    expect(block.textContent).toContain('2s of 5s used · 3s remaining');
    expect(block.textContent).toContain('Waiting is not agent time');
    expect(block.firstElementChild?.className).toContain('flex-col');
    expect(block.firstElementChild?.className).toContain('sm:flex-row');
  });

  it.each(['max_continuations', 'unit_wall', 'unit_agent', 'tokens_unknown'])(
    'explains %s without an action or a misleading zero token count',
    (reason) => {
      render(
        <ImplementationContinuation
          view={recovery({ state: 'stopped', reason, canContinue: false })}
          busy={false}
          allowed
        />,
      );
      const block = screen.getByRole('region', { name: 'Implementation recovery' });
      expect(block.textContent).not.toContain(reason);
      expect(block.textContent).not.toContain('0 tokens');
      expect(within(block).queryByRole('button')).toBeNull();
    },
  );

  it('explains an unconfirmed executor start in the existing stopped recovery notice', () => {
    render(
      <ImplementationContinuation
        view={recovery({
          state: 'stopped',
          reason: 'escalation_start_unknown',
          canContinue: false,
        })}
        busy={false}
        allowed
      />,
    );
    const notice = screen.getByRole('region', { name: 'Implementation recovery' });
    expect(
      within(notice).getByText(/unclear whether the replacement executor started/),
    ).toBeTruthy();
    expect(within(notice).queryByRole('button')).toBeNull();
  });

  it('respects the daemon capability and access denial', () => {
    const onContinue = vi.fn();
    const { rerender } = render(
      <ImplementationContinuation
        view={recovery({ canContinue: false })}
        busy={false}
        allowed
        onContinue={onContinue}
      />,
    );
    expect(screen.queryByRole('button')).toBeNull();
    rerender(
      <ImplementationContinuation
        view={recovery()}
        busy={false}
        allowed={false}
        onContinue={onContinue}
      />,
    );
    expect(screen.getByRole('button', { name: 'Continue' }).hasAttribute('disabled')).toBe(true);
  });

  it('reads a direct route and reload without dispatching a command', async () => {
    const api = mount();
    await screen.findByRole('region', { name: 'Implementation recovery' });
    expect(api.retry).not.toHaveBeenCalled();
    cleanup();
    const reloaded = mount();
    await screen.findByRole('region', { name: 'Implementation recovery' });
    expect(api.retry).not.toHaveBeenCalled();
    expect(reloaded.retry).not.toHaveBeenCalled();
  });

  it('drops the previous group projection immediately when the selected group changes', () => {
    const callbacks: ((view: GroupView) => void)[] = [];
    vi.spyOn(liveTopics, 'watch').mockImplementation((_api, _topic, onData) => {
      callbacks.push(onData as (view: GroupView) => void);
      return Object.assign(vi.fn(), { refresh: vi.fn() });
    });
    const api = fakeApi();
    const onError = vi.fn();
    const { result, rerender } = renderHook(
      ({ slug }) => useGroupView(api, 'run1', slug, onError),
      { initialProps: { slug: 'login' } },
    );
    act(() => callbacks[0]!(recovery()));
    expect(result.current.view?.implementationContinuation).toBeTruthy();
    rerender({ slug: 'docs' });
    expect(result.current.view).toBeNull();
    act(() => callbacks[1]!(groupView({ slug: 'docs' })));
    expect(result.current.view?.implementationContinuation).toBeUndefined();
    expect(api.retry).not.toHaveBeenCalled();
  });

  it('uses one existing retry command for Continue and refreshes after refusal without autoretry', async () => {
    const retry = vi.fn(async () => {
      throw new Error('Budget changed; refresh required');
    });
    const { implementationContinuation } = recovery();
    // This legacy response has a recovery capability but no managed step projection.
    const api = mount(
      groupView({ implementationContinuation: implementationContinuation! }),
      retry,
    );
    const button = await screen.findByRole('button', { name: 'Continue' });
    const before = vi.mocked(api.group).mock.calls.length;
    fireEvent.click(button);
    await waitFor(() => expect(api.group).toHaveBeenCalledTimes(before + 1));
    expect(retry).toHaveBeenCalledExactlyOnceWith('run1', 'login', {
      continueImplementation: true,
      attemptSeq: 1,
    });
    expect(screen.getAllByText('Budget changed; refresh required').length).toBeGreaterThan(0);
    expect(FakeSocket.last!.sent.some((message) => message.op === 'refresh')).toBe(true);
  });

  it('does not offer generic retry shortcuts while waiting for exit', async () => {
    const api = mount(recovery({ state: 'waiting_exit', canContinue: false }));
    await screen.findByRole('region', { name: 'Implementation recovery' });
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'More actions: Sign-in' })).toBeNull();
    expect(api.retry).not.toHaveBeenCalled();
  });

  it('restores ordinary retry when the current group no longer has active recovery', async () => {
    mount(groupView({ status: 'failed' }));
    await screen.findByRole('button', { name: 'More actions: Sign-in' });
    expect(screen.queryByRole('region', { name: 'Implementation recovery' })).toBeNull();
  });

  it.each(['unit_tokens', 'session_mismatch'])(
    'does not show an Answer loop for a definitive %s stop',
    async (reason) => {
      const view = recovery({
        state: 'stopped',
        reason,
        canContinue: false,
        attemptSeq: undefined,
      });
      view.status = 'needs_human';
      const api = mount(view);
      act(() =>
        FakeSocket.last!.send({
          event: 'snapshot',
          seq: 2,
          runs: [runView({ groups: [groupRow({ status: 'needs_human', humanOnly: 'request' })] })],
        }),
      );
      await screen.findByRole('region', { name: 'Implementation recovery' });
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
      expect(api.answer).not.toHaveBeenCalled();
    },
  );

  it('distinguishes runtime telemetry waiting from the process-tree barrier', () => {
    render(
      <ImplementationContinuation
        view={recovery({
          state: 'waiting_exit',
          reason: 'waiting_for_runtime_exit',
          canContinue: false,
        })}
        busy={false}
        allowed
      />,
    );
    const block = screen.getByRole('region', { name: 'Implementation recovery' });
    expect(block.textContent).toContain('The previous process tree has exited.');
    expect(block.textContent).not.toContain('Waiting for confirmed exit');
  });
});
