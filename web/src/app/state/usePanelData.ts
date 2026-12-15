import { useCallback, useMemo } from 'react';

import type { Api } from '../../shared/api/api.ts';
import type { SocketFactory } from '../../shared/api/stream.ts';
import { useRuns } from '../../shared/api/runs/useRuns.ts';
import { notifyError } from '../../shared/lib/browser/notify.ts';
import { usePreference } from '../../shared/lib/browser/preferences.ts';
import { useAuthorChoices } from '../../shared/lib/catalog/authors.ts';
import { displayPaths, waitingByRepository } from '../../shared/lib/catalog/repositories.ts';
import {
  matchingProjects,
  hasFilter,
  noFilter,
  type ProjectFilter,
} from '../../shared/lib/catalog/projectOrganization.ts';
import { useNotificationCenter } from '../notifications.ts';
import { useChrome } from './useChrome.ts';
import { useRouteEffects } from './useRouteEffects.ts';
import { useRouteState } from './routeState.ts';

/** What the panel reads: preferences, the route, the stream of runs and the state of the chrome. */
export function usePanelData(api: Api, openStream: SocketFactory) {
  const [chosen, rememberProject] = usePreference<string | null>('repository', null);
  const [allChosen, setAllChosen] = usePreference('projects.all', false);
  const [onlyReplies, setOnlyReplies] = usePreference('onlyReplies', false);
  const { route, setRoute, lastRun } = useRouteState();
  const addressedRepository =
    route.view === 'queue' && route.run && route.run !== 'new' ? (route.repository ?? null) : null;
  // the local mode has no authors: a stale `author` of the address is not sent
  const authorMode = useAuthorChoices(api).enabled;
  const state = useRuns(
    api,
    openStream,
    chosen,
    route.view === 'runs' ? route.run : null,
    notifyError,
    !allChosen,
    route.view === 'runs' && authorMode ? (route.author ?? null) : null,
    addressedRepository,
  );
  const { runs, selected, registry } = state;
  const chrome = useChrome(route.view);
  // without an enabled project there is nothing to show in the mode
  const allProjects = allChosen && !addressedRepository && registry.some((entry) => entry.enabled);
  const [filter, setProjectFilter] = usePreference<ProjectFilter>('projects.filter', noFilter);
  const { globalQueue } = state;
  const projects = useMemo(
    () => projectScope({ registry, runs, globalQueue }, allProjects ? filter : noFilter),
    [registry, runs, globalQueue, allProjects, filter],
  );
  // choosing a project leaves the mode
  const setChosen = useCallback(
    (path: string | null) => {
      rememberProject(path);
      setAllChosen(false);
      setProjectFilter(noFilter);
    },
    [rememberProject, setAllChosen, setProjectFilter],
  );
  const disabled = useMemo(() => {
    const off = new Set(registry.filter((entry) => !entry.enabled).map((entry) => entry.path));
    return (repository: string) => off.has(repository);
  }, [registry]);
  useRouteEffects(route, projects.runs, selected, setRoute, {
    allProjects,
    setChosen,
    registry,
    disabled,
  });
  const notifications = useNotificationCenter(
    runs,
    (item) => setRoute({ view: 'runs', run: item.runId, group: item.slug, step: null, tab: null }),
    state.loaded,
    state.listedRuns,
  );
  return {
    api,
    // Every request names its repository, so it never depends on the server's default.
    scopedApi: useMemo(() => api.forRepository(selected), [api, selected]),
    chosen,
    setChosen,
    rememberProject,
    allProjects,
    setAllProjects: setAllChosen,
    projects,
    setProjectFilter,
    onlyReplies,
    setOnlyReplies,
    route,
    setRoute,
    lastRun,
    state,
    chrome,
    notifications,
    waitingRepositories: useMemo(() => waitingByRepository(registry), [registry]),
    repositoryPaths: useMemo(() => displayPaths(registry), [registry]),
  };
}

function projectScope(
  state: Pick<ReturnType<typeof useRuns>, 'registry' | 'runs' | 'globalQueue'>,
  filter: ProjectFilter,
) {
  const registry = matchingProjects(state.registry, filter);
  const paths = hasFilter(filter) ? new Set(registry.map((entry) => entry.path)) : null;
  const runs = paths ? state.runs.filter((run) => paths.has(run.repository)) : state.runs;
  const globalCount = paths
    ? state.globalQueue?.items.filter((item) => paths.has(item.repository)).length
    : state.globalQueue?.items.length;
  return { registry, paths, runs, filter, globalCount };
}

export type PanelData = ReturnType<typeof usePanelData>;
