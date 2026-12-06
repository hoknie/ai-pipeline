// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from './render.tsx';
import { fakeApi } from './fixtures.ts';
import { ImprovementsPage } from '../src/features/improvements/index.ts';
import { useRouteState } from '../src/app/state/routeState.ts';
import { tabRoute } from '../src/app/state/tabRoute.ts';
import { formatRoute, parseRoute } from '../src/shared/lib/nav/route.ts';
import {
  improvementFiltersOf,
  improvementsRoute,
} from '../src/shared/lib/nav/improvementsRoute.ts';

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

const filters = {
  project: '/repo with spaces',
  pipeline: 'build/test',
  status: 'proposed',
  period: '7d' as const,
  sourceRun: 'run+1',
  sourceTask: 'task/1',
  offset: 50,
  limit: 25,
};

describe('improvements navigation', () => {
  it('round-trips the detail and the complete list selection', () => {
    const route = improvementsRoute(filters, 'proposal/1');
    const parsed = parseRoute(formatRoute(route));
    expect(parsed.run).toBe('proposal/1');
    expect(improvementFiltersOf(parsed)).toEqual(filters);
    expect(formatRoute(parseRoute('#improvements'))).toBe('#improvements');
  });

  it('normalizes invalid period and pagination without crashing on a malformed detail', () => {
    const route = parseRoute('#improvements/%XX?period=wrong&offset=-1&limit=9999');
    expect(route.run).toBeNull();
    expect(improvementFiltersOf(route)).toMatchObject({ period: '30d', offset: 0, limit: 25 });
    expect(improvementFiltersOf(parseRoute('#improvements?offset=1.5&limit=0'))).toMatchObject({
      offset: 0,
      limit: 25,
    });
  });

  it('opens the section without leaking a run id and keeps an active selection', () => {
    const source = parseRoute('#runs/run1/group');
    expect(formatRoute(tabRoute('improvements', source, 'run1'))).toBe('#improvements');
    const route = improvementsRoute(filters, 'proposal1');
    expect(tabRoute('improvements', route, 'run1')).toBe(route);
  });

  it('restores a deep-linked list and page on Back after filters and detail navigation', async () => {
    const initial = improvementsRoute(filters);
    window.history.replaceState(null, '', `/${formatRoute(initial)}`);
    const hook = renderHook(useRouteState);
    expect(improvementFiltersOf(hook.result.current.route)).toEqual(filters);
    const changed = { ...filters, status: 'observing', offset: 0 };
    act(() => hook.result.current.setRoute(improvementsRoute(changed)));
    await waitFor(() => expect(window.location.hash).toContain('status=observing'));
    act(() => hook.result.current.setRoute(improvementsRoute(changed, 'proposal1')));
    await waitFor(() => expect(window.location.hash).toContain('/proposal1'));
    act(() => window.history.back());
    await waitFor(() => expect(hook.result.current.route.run).toBeNull());
    expect(improvementFiltersOf(hook.result.current.route)).toEqual(changed);
    act(() => window.history.back());
    await waitFor(() => expect(improvementFiltersOf(hook.result.current.route)).toEqual(filters));
  });

  it('keeps an explicit project on Back even when the shell default project changes', async () => {
    const api = fakeApi();
    function Page({ repository }: { repository: string }) {
      const nav = useRouteState();
      return (
        <ImprovementsPage
          api={api}
          repository={repository}
          repositories={['/explicit', '/other', '/default', '/changed-default']}
          route={nav.route}
          onRoute={nav.setRoute}
        />
      );
    }
    window.history.replaceState(null, '', '/#improvements?project=%2Fexplicit&offset=25');
    const view = render(<Page repository="/default" />);
    expect((screen.getByLabelText('Project') as HTMLSelectElement).value).toBe('/explicit');
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: '/other' } });
    await waitFor(() => expect(window.location.hash).toContain('project=%2Fother'));
    view.rerender(<Page repository="/changed-default" />);
    act(() => window.history.back());
    await waitFor(() =>
      expect((screen.getByLabelText('Project') as HTMLSelectElement).value).toBe('/explicit'),
    );
    expect(window.location.hash).toBe('#improvements?project=%2Fexplicit&offset=25');
    await waitFor(() =>
      expect(api.improvementList).toHaveBeenLastCalledWith(
        expect.objectContaining({ repository: '/explicit', offset: 25 }),
      ),
    );
  });

  it('reloads the query when only the source task changes and restores it on Back', async () => {
    const api = fakeApi();
    function Page() {
      const nav = useRouteState();
      return (
        <ImprovementsPage
          api={api}
          repository="/default"
          route={nav.route}
          onRoute={nav.setRoute}
        />
      );
    }
    const taskRoute = (sourceTask: string) =>
      improvementsRoute({
        project: '/repo',
        sourceTask,
        pipeline: 'feature',
        period: 'all',
        offset: 25,
      });
    window.history.replaceState(null, '', `/${formatRoute(taskRoute('task/one'))}`);
    render(<Page />);
    await waitFor(() =>
      expect(api.improvementList).toHaveBeenLastCalledWith({
        repository: '/repo',
        pipeline: 'feature',
        sourceTaskId: 'task/one',
        offset: 25,
        limit: 25,
      }),
    );
    vi.mocked(api.improvementList).mockClear();
    act(() => {
      window.location.hash = formatRoute(taskRoute('task/two'));
    });
    await waitFor(() =>
      expect(api.improvementList).toHaveBeenLastCalledWith({
        repository: '/repo',
        pipeline: 'feature',
        sourceTaskId: 'task/two',
        offset: 25,
        limit: 25,
      }),
    );
    vi.mocked(api.improvementList).mockClear();
    act(() => window.history.back());
    await waitFor(() =>
      expect(api.improvementList).toHaveBeenLastCalledWith({
        repository: '/repo',
        pipeline: 'feature',
        sourceTaskId: 'task/one',
        offset: 25,
        limit: 25,
      }),
    );
  });
});
