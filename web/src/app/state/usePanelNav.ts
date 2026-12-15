import { navRunCounts, runsOf } from '../../features/runs/index.ts';
import { requestFocus } from '../../shared/lib/browser/hotkeys.ts';
import { formatRoute, type Route, type View } from '../../shared/lib/nav/route.ts';
import type { NavProps } from '../shell/nav/NavSidebar.tsx';
import type { PanelData } from './usePanelData.ts';
import type { useRepositoryActions } from './useRepositoryActions.ts';
import { tabRoute } from './tabRoute.ts';
import { lastSwarmTab, routeOfSwarmTarget, swarmTabOfRoute } from '../../features/swarm/index.ts';
import { useImprovementAvailability } from '../../shared/lib/improvements/availability.tsx';

/** The properties of the navigation strip: tabs, counters and the repository menu. */
export function usePanelNav(panel: PanelData, actions: RepositoryActions): NavProps {
  const { route, setRoute, allProjects, chrome } = panel;
  const { selected, queue } = panel.state;
  const { working, waiting } = navRunCounts(
    runsOf(panel.projects.runs, allProjects ? null : selected),
  );
  const improvementsEnabled = useImprovementAvailability().status === 'enabled';
  const destination = (view: View) => {
    const target = tabRoute(view, route, panel.lastRun.current);
    return target.view === 'settings' && target.run === 'improvements' && !improvementsEnabled
      ? { ...target, run: 'general' }
      : target;
  };
  return {
    view: route.view,
    hrefFor: (view: View) => formatRoute(destination(view)),
    onNavigate: (view: View) => {
      setRoute(destination(view));
    },
    onRoute: setRoute,
    // the section «Swarm» opens the tab it was left on; inside it a click keeps the open place
    hrefSwarm: formatRoute(swarmRoute(route)),
    onOpenSwarm: () => setRoute(swarmRoute(route)),
    repository: {
      repositories: panel.state.repositories,
      paths: panel.repositoryPaths,
      selected,
      allProjects,
      registry: panel.state.registry,
      filter: panel.projects.filter,
      onAllProjects: (filter) => void actions.selectAllProjects(filter),
      waiting: panel.waitingRepositories,
      onSelect: (path) => void actions.selectRepository(path),
      onAdd: actions.addRepository,
      browse: panel.api.directories,
    },
    working,
    waiting,
    queued:
      panel.projects.globalCount ??
      (allProjects ? queuedInProjects(panel) : (queue?.items.length ?? 0)),
    onPalette: () => chrome.setPalette(true),
    // on the page of a new task the button moves the focus to its form instead of opening the dialog
    onNewTask:
      queue || panel.state.globalQueue
        ? route.view === 'queue' && route.run === 'new'
          ? () => requestFocus('new-task-page')
          : chrome.newTask.openNewTask
        : undefined,
    notifications: panel.notifications,
  };
}

/** The route of the section «Swarm»: the open one inside it, else its last tab. */
function swarmRoute(route: Route): Route {
  if (swarmTabOfRoute(route) !== null) return route;
  return routeOfSwarmTarget({ tab: lastSwarmTab(), entry: null });
}

type RepositoryActions = ReturnType<typeof useRepositoryActions>;

/** The tasks waiting in the queues of every enabled project. */
function queuedInProjects(panel: PanelData): number {
  const enabled = panel.projects.paths ?? new Set(panel.state.repositories);
  let sum = 0;
  for (const [repository, view] of panel.state.queues) {
    if (enabled.has(repository)) sum += view.items.length;
  }
  return sum;
}
