// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { useTaskMentions } from '../src/app/state/useTaskMentions.ts';
import { useRepositoryActions } from '../src/app/state/useRepositoryActions.ts';
import { useRouteEffects } from '../src/app/state/useRouteEffects.ts';
import type { PanelData } from '../src/app/state/usePanelData.ts';
import { ConfirmProvider } from '../src/shared/ui/overlays/confirm.tsx';
import { TooltipProvider } from '../src/shared/ui/feedback/tooltip.tsx';
import { parseRoute } from '../src/shared/lib/nav/route.ts';
import { QueueMentionTargetContext } from '../src/shared/ui/forms/mentions/TaskMentions.tsx';
import QueuePage from '../src/features/queue/QueuePage.tsx';
import { fakeApi, queueItem, queueOf, repositoryView } from './fixtures.ts';
import type { TaskReference } from '../src/shared/lib/markdown/mentions/types.ts';
import { useSelection } from '../src/shared/api/runs/useSelection.ts';
import type { RunsState } from '../src/shared/api/runs/useRunsStore.ts';

const item: TaskReference = {
  key: 'OTHER-8',
  repository: '/other',
  id: 'item8',
  ref: 'item',
  title: 'Other task',
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function panelData(dirty = false): PanelData {
  return {
    api: fakeApi(),
    route: parseRoute('#queue'),
    setRoute: vi.fn(),
    chosen: '/own',
    setChosen: vi.fn(),
    lastRun: { current: null },
    allProjects: false,
    chrome: { dirty: { current: dirty }, newTask: { open: true, setOpen: vi.fn() } },
    state: {
      selected: '/own',
      registry: [repositoryView('/other', { slug: 'other' })],
      queues: new Map(),
      runs: [],
    },
  } as unknown as PanelData;
}

function respond(ref: TaskReference) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({ ok: true, json: async () => ({ refs: [ref] }) }),
  );
}

function Navigation({ panel }: { panel: PanelData }) {
  const actions = useRepositoryActions(panel);
  const support = useTaskMentions(panel, actions);
  return <button onClick={() => support.navigate(item)}>Open mention</button>;
}

describe('mention navigation', () => {
  it('invalidates metadata when the project/task snapshot or focused access context changes', () => {
    const panel = panelData();
    const actions = { openProject: vi.fn() } as unknown as ReturnType<typeof useRepositoryActions>;
    const { result, rerender } = renderHook(({ panel }) => useTaskMentions(panel, actions), {
      initialProps: { panel },
    });
    const first = result.current;
    act(() => window.dispatchEvent(new Event('focus')));
    expect(result.current).not.toBe(first);
    const focused = result.current;
    rerender({ panel: { ...panel, state: { ...panel.state, queues: new Map() } } });
    expect(result.current).not.toBe(focused);
  });
  it.each(['/own', '/other'])(
    'guards dirty mention navigation to %s without a second prompt',
    async (repository) => {
      respond({ ...item, repository, ref: 'run', id: 'run8' });
      const panel = panelData(true);
      render(
        <ConfirmProvider>
          <Navigation panel={panel} />
        </ConfirmProvider>,
      );
      fireEvent.click(screen.getByText('Open mention'));
      fireEvent.click(await screen.findByRole('button', { name: 'Stay' }));
      expect(panel.setChosen).not.toHaveBeenCalled();
      expect(panel.setRoute).not.toHaveBeenCalled();
      expect(panel.chrome.dirty.current).toBe(true);
      expect(panel.chrome.newTask.setOpen).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('Open mention'));
      fireEvent.click(await screen.findByRole('button', { name: 'Leave' }));
      await waitFor(() => expect(panel.setRoute).toHaveBeenCalledWith(parseRoute('#runs/run8')));
      if (repository === '/own') expect(panel.setChosen).not.toHaveBeenCalled();
      else expect(panel.setChosen).toHaveBeenCalledWith('/other');
      expect(panel.chrome.newTask.setOpen).toHaveBeenCalledWith(false);
      expect(panel.chrome.dirty.current).toBe(false);
      expect(screen.queryByRole('alertdialog')).toBeNull();
    },
  );
  it('keeps ordinary selection of the current repository a no-op, even with dirty edits', async () => {
    const panel = panelData(true);
    const { result } = renderHook(() => useRepositoryActions(panel), { wrapper: ConfirmProvider });
    await act(async () => expect(await result.current.selectRepository('/own')).toBe(true));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(panel.chrome.dirty.current).toBe(true);
    expect(panel.setChosen).not.toHaveBeenCalled();
    expect(panel.setRoute).not.toHaveBeenCalled();
  });
  it('does not leave a closed source dialog after an outstanding confirmation completes', async () => {
    respond(item);
    const panel = panelData(true);
    const { rerender } = render(
      <ConfirmProvider>
        <Navigation panel={panel} />
      </ConfirmProvider>,
    );
    fireEvent.click(screen.getByText('Open mention'));
    await screen.findByRole('button', { name: 'Leave' });
    rerender(
      <ConfirmProvider>
        <Navigation
          panel={{
            ...panel,
            chrome: { ...panel.chrome, newTask: { ...panel.chrome.newTask, open: false } },
          }}
        />
      </ConfirmProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    await act(async () => undefined);
    expect(panel.setChosen).not.toHaveBeenCalled();
    expect(panel.setRoute).not.toHaveBeenCalled();
    expect(panel.chrome.dirty.current).toBe(true);
  });
  it('selects the project and specific waiting target on activation', async () => {
    respond(item);
    const panel = panelData();
    render(
      <ConfirmProvider>
        <Navigation panel={panel} />
      </ConfirmProvider>,
    );
    fireEvent.click(screen.getByText('Open mention'));
    await waitFor(() => expect(panel.setChosen).toHaveBeenCalledWith('/other'));
    expect(panel.setRoute).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'queue',
        run: 'item8',
        repository: '/other',
        mention: 'OTHER-8',
      }),
    );
  });
  it('clears an addressed queue when explicitly choosing another project', async () => {
    const { result } = renderHook(
      () => {
        const [route, setRoute] = useState(parseRoute('#queue/items/item8?repository=%2Fother'));
        const [selected, setChosen] = useState<string | null>('/other');
        const panel = {
          ...panelData(),
          route,
          setRoute,
          setChosen,
          state: { ...panelData().state, selected },
        };
        useRouteEffects(route, [], selected, setRoute, {
          allProjects: false,
          setChosen,
          registry: panel.state.registry,
          disabled: () => false,
        });
        return { actions: useRepositoryActions(panel), selected, route };
      },
      { wrapper: ConfirmProvider },
    );
    await act(async () => {
      await result.current.actions.selectRepository('/own');
    });
    expect(result.current.selected).toBe('/own');
    expect(result.current.route).toEqual(parseRoute('#queue'));
  });
  it('reads a disabled project only for its explicit queue address, never offering it for selection', () => {
    const api = fakeApi();
    const view = queueOf({ repository: '/other', items: [queueItem('item8', 'Target', 8)] });
    const state = {
      home: '/own',
      registry: [repositoryView('/own'), repositoryView('/other', { enabled: false })],
      queues: new Map([['/other', view]]),
      globalQueue: null,
    } as RunsState;
    const { result, rerender } = renderHook(
      ({ addressed }) => useSelection(api, state, vi.fn(), '/other', addressed),
      { initialProps: { addressed: '/other' as string | null } },
    );
    expect(result.current.selected).toBe('/other');
    expect(result.current.queue?.items[0]?.id).toBe('item8');
    expect(result.current.repositories).toEqual(['/own']);
    rerender({ addressed: null });
    expect(result.current.selected).toBe('/own');
    rerender({ addressed: '/unregistered' });
    expect(result.current.selected).toBe('/own');
  });
  it.each([
    '#queue/items/%?repository=repo',
    '#queue/%?repository=repo',
    '#queue/items/%E0%A4%A?repository=repo',
  ])('falls back safely from a malformed queue address %s', (hash) => {
    expect(parseRoute(hash)).toEqual(parseRoute('#queue'));
  });
  it('re-resolves an addressed item on direct open after it started', async () => {
    respond({ ...item, ref: 'run', id: 'run8' });
    const panel = panelData();
    panel.route = parseRoute('#queue/items/item8?repository=%2Fother&key=OTHER-8');
    const actions = { openProject: vi.fn() } as unknown as ReturnType<typeof useRepositoryActions>;
    renderHook(() => useTaskMentions(panel, actions));
    await waitFor(() => expect(panel.setRoute).toHaveBeenCalledWith(parseRoute('#runs/run8')));
    expect(actions.openProject).not.toHaveBeenCalled();
  });
  it('selects the addressed project on a direct waiting-item route', () => {
    const route = parseRoute('#queue/items/item8?repository=%2Fother');
    const setChosen = vi.fn();
    renderHook(() =>
      useRouteEffects(route, [], '/own', vi.fn(), {
        allProjects: false,
        setChosen,
        registry: [],
        disabled: () => false,
      }),
    );
    expect(setChosen).toHaveBeenCalledWith('/other');
  });
  it('opens and focuses the specific waiting card, showing its unchanged description', async () => {
    const task = queueItem('item8', 'Original **description**', 1);
    const api = fakeApi();
    render(
      <TooltipProvider>
        <ConfirmProvider>
          <QueueMentionTargetContext.Provider value={{ id: 'item8', repository: '/other' }}>
            <QueuePage
              api={api}
              queue={queueOf({ repository: '/other', items: [task] })}
              now={0}
              drafts={{}}
              onDraft={vi.fn()}
              onQueue={vi.fn()}
              onError={vi.fn()}
              onNewTask={vi.fn()}
            />
          </QueueMentionTargetContext.Provider>
        </ConfirmProvider>
      </TooltipProvider>,
    );
    await act(async () => undefined);
    expect(screen.getByText('description').tagName).toBe('STRONG');
    expect(document.activeElement?.getAttribute('data-id')).toBe('item8');
    expect(task.task).toBe('Original **description**');
  });
});
