import { useTranslation } from 'react-i18next';

import type { Api } from '../shared/api/api.ts';
import { DecisionPanel } from '../features/improvements/index.ts';
import { AppShell } from './shell/AppShell.tsx';
import { DaemonBanner } from './shell/DaemonBanner.tsx';
import { StatusBar } from './shell/status/StatusBar.tsx';
import { ConfirmProvider } from '../shared/ui/overlays/confirm.tsx';
import { sectionLabel } from './sections.ts';
import { browserSocket, type SocketFactory } from '../shared/api/stream.ts';
import { TagsProvider } from '../shared/lib/catalog/tags.tsx';
import { Overlays } from './pages/Overlays.tsx';
import { PageSwitch } from './pages/PageSwitch.tsx';
import { usePanelData } from './state/usePanelData.ts';
import { useAppHotkeys } from './state/useAppHotkeys.ts';
import { usePanelNav } from './state/usePanelNav.ts';
import { useRepositoryActions } from './state/useRepositoryActions.ts';
import { useTaskMentions } from './state/useTaskMentions.ts';
import {
  TaskMentionsProvider,
  QueueMentionTargetContext,
} from '../shared/ui/forms/mentions/TaskMentions.tsx';

/** The panel: the confirmation dialog wraps it, so a repository switch can ask first. */
export function App(props: { api: Api; openStream?: SocketFactory }) {
  return (
    <ConfirmProvider>
      <Panel {...props} />
    </ConfirmProvider>
  );
}

function Panel({ api, openStream = browserSocket }: { api: Api; openStream?: SocketFactory }) {
  const { t } = useTranslation();
  const panel = usePanelData(api, openStream);
  const { state, route, setRoute } = panel;
  const actions = useRepositoryActions(panel);
  const nav = usePanelNav(panel, actions);
  const mentions = useTaskMentions(panel, actions);
  useAppHotkeys(nav);
  return (
    <TaskMentionsProvider support={mentions}>
      <QueueMentionTargetContext.Provider
        value={
          route.view === 'queue' && route.run && route.repository
            ? { id: route.run, repository: route.repository }
            : null
        }
      >
        <TagsProvider tags={state.tags} onTags={state.setTags}>
          <AppShell
            footer={
              <StatusBar
                runs={state.runs}
                selected={state.selected}
                allProjects={panel.allProjects}
                connection={state.connection}
                streamedProcesses={state.streamedProcesses}
                api={api}
                onOpenGroup={(entry) =>
                  setRoute({
                    view: 'runs',
                    run: entry.runId,
                    group: entry.group,
                    step: entry.step,
                    tab: null,
                  })
                }
              />
            }
            nav={nav}
          >
            <Overlays panel={panel} />
            <DaemonBanner daemon={state.daemon} />
            <details
              open={new URLSearchParams(window.location.search).has('improvementConfirmation')}
            >
              <summary>{t('improvements.title')}</summary>
              <DecisionPanel
                api={api}
                confirmationId={
                  new URLSearchParams(window.location.search).get('improvementConfirmation') ??
                  undefined
                }
              />
            </details>
            <h1 className="sr-only">{sectionLabel(route.view, t)}</h1>
            <PageSwitch panel={panel} actions={actions} />
          </AppShell>
        </TagsProvider>
      </QueueMentionTargetContext.Provider>
    </TaskMentionsProvider>
  );
}
