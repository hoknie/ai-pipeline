import { useEffect, useMemo, useRef, useState } from 'react';
import { taskRefs } from '../../shared/api/catalog/taskRefsApi.ts';
import { taskReferenceHref, type TaskReference } from '../../shared/lib/markdown/mentions/types.ts';
import { parseRoute } from '../../shared/lib/nav/route.ts';
import type { PanelData } from './usePanelData.ts';
import type { useRepositoryActions } from './useRepositoryActions.ts';

/** Read-only metadata is invalidated along with the panel's project/task/access snapshots. */
export function useTaskMentions(
  panel: PanelData,
  actions: ReturnType<typeof useRepositoryActions>,
) {
  const latest = useRef({ panel, actions });
  latest.current = { panel, actions };
  const navigation = useRef(0);
  // A response belongs to one activation and one source surface, not just to its URL.
  useEffect(
    () => () => {
      navigation.current++;
    },
    [panel.route, panel.chrome.newTask.open],
  );
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const invalidate = () => setRevision((value) => value + 1);
    window.addEventListener('focus', invalidate);
    return () => window.removeEventListener('focus', invalidate);
  }, []);
  const support = useMemo(
    () => ({
      resolve: taskRefs,
      navigate: (target: TaskReference) => {
        const origin = latest.current.panel.route;
        const dialog = latest.current.panel.chrome.newTask.open;
        const request = ++navigation.current;
        const isCurrent = () =>
          navigation.current === request &&
          latest.current.panel.route === origin &&
          latest.current.panel.chrome.newTask.open === dialog;
        // A waiting task may have started since the decoration was rendered.
        void taskRefs([target.key]).then(async (refs) => {
          const current = refs.find((ref) => ref.key === target.key);
          if (!current || !isCurrent()) return;
          const opened = await latest.current.actions.openProject(
            current.repository,
            parseRoute(taskReferenceHref(current)),
            isCurrent,
          );
          if (opened) latest.current.panel.chrome.newTask.setOpen(false);
        });
      },
    }),
    [
      revision,
      panel.api,
      panel.state.queues,
      panel.state.globalQueue,
      panel.state.runs,
      panel.state.registry,
      panel.state.selected,
      panel.state.connection,
    ],
  );
  const { route } = panel;
  useEffect(() => {
    if (route.view !== 'queue' || !route.mention || !route.repository || !route.run) return;
    let current = true;
    void taskRefs([route.mention]).then((refs) => {
      const ref = refs[0];
      if (!current || !ref) return;
      if (ref.ref === 'run' || ref.id !== route.run || ref.repository !== route.repository)
        latest.current.panel.setRoute(parseRoute(taskReferenceHref(ref)));
    });
    return () => {
      current = false;
    };
  }, [route.view, route.run, route.repository, route.mention, support]);
  return support;
}
