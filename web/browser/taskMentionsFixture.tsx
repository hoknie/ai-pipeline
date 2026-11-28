import { useRef, useState } from 'react';
import { useRepositoryActions } from '../src/app/state/useRepositoryActions.ts';
import { useTaskMentions } from '../src/app/state/useTaskMentions.ts';
import type { PanelData } from '../src/app/state/usePanelData.ts';
import QueuePage from '../src/features/queue/QueuePage.tsx';
import type { Api } from '../src/shared/api/api.ts';
import type { QueueItemView, QueueView, RepositoryView } from '../src/shared/api/types.ts';
import { useSelection } from '../src/shared/api/runs/useSelection.ts';
import type { RunsState } from '../src/shared/api/runs/useRunsStore.ts';
import { formatRoute, parseRoute } from '../src/shared/lib/nav/route.ts';
import { TooltipProvider } from '../src/shared/ui/feedback/tooltip.tsx';
import {
  QueueMentionTargetContext,
  TaskMentionsProvider,
} from '../src/shared/ui/forms/mentions/TaskMentions.tsx';
import { Markdown } from '../src/shared/ui/layout/Markdown.tsx';
import { ConfirmProvider } from '../src/shared/ui/overlays/confirm.tsx';

function item(id: string, title: string, task: string, number: number): QueueItemView {
  return {
    id,
    title,
    task,
    number,
    position: number,
    pipeline: 'feature',
    pipelineName: 'Feature',
    variant: 'default',
    variantName: 'Default',
    provider: null,
    providerName: null,
    author: null,
    createdBySystem: false,
    groups: null,
    autoDeliver: null,
    deliveryMode: null,
    tags: [],
    inheritTags: true,
    skip: [],
    readiness: 'ready',
    after: [],
    links: [],
    linkedBy: [],
    postponed: false,
    filtered: false,
    createdAt: 1,
    error: null,
    run: null,
    cleansRun: false,
    hold: null,
    attachments: [],
  };
}

function queue(repository: string, items: QueueItemView[]): QueueView {
  return {
    scope: 'project',
    repository,
    status: 'stopped',
    parallel: 1,
    autopilot: false,
    autoAnswer: false,
    skipFailed: false,
    autoDeliver: true,
    deliveryMode: 'worktree',
    autopilotAnswer: null,
    autopilotAnswerDefault: 'Agree',
    onLimit: 'wait',
    filter: { pipelines: [], tags: [] },
    filterTags: [],
    stop: null,
    freezeCandidate: null,
    items,
    runs: [],
    skipped: [],
    updatedAt: 1,
  };
}

function repository(path: string, enabled: boolean): RepositoryView {
  return {
    path,
    displayPath: path,
    addedAt: 1,
    name: null,
    label: path.slice(1),
    slug: path.slice(1),
    enabled,
    color: null,
    unfinished: 0,
    waiting: 0,
    queued: 0,
  };
}

const own = queue('/own', [item('item8', 'Wrong project task', 'Own project description', 8)]);
const other = queue('/other', [
  item('item7', 'Other waiting task', 'Unrelated description', 7),
  item('item8', 'Mention target', 'Original **description**, unchanged across projects.', 8),
]);
const initialQueues = new Map([['/own', own]]);
const runs: never[] = [];
// Only I/O is replaced: production hooks still resolve mentions over HTTP and select the queue.
function scopedApi(path: string): Api {
  return {
    forRepository: scopedApi,
    queue: async () => (path === '/other' ? other : own),
    pipelines: async () => ({
      repository: path,
      pipelines: [],
      providers: [],
      providerNames: {},
      errors: [],
    }),
    accessMe: async () => ({ actor: 'local', userId: null }),
    tags: async () => [],
  } as unknown as Api;
}
const api = scopedApi('/own');

function useFixturePanel() {
  const [route, setRoute] = useState(() => parseRoute('#queue'));
  const [chosen, setChosen] = useState<string | null>('/own');
  const [queues, setQueues] = useState(initialQueues);
  const [registry, setRegistry] = useState(() => [
    repository('/own', true),
    repository('/other', !new URLSearchParams(window.location.search).has('disabled')),
  ]);
  const dirty = useRef(false);
  const lastRun = useRef<string | null>(null);
  const [open, setOpen] = useState(false);
  const state = { home: '/own', registry, queues, globalQueue: null };
  const selection = useSelection(
    api,
    state as RunsState,
    setQueues,
    chosen,
    route.view === 'queue' ? (route.repository ?? null) : null,
  );
  const panel = {
    api,
    route,
    setRoute,
    chosen,
    setChosen,
    lastRun,
    allProjects: false,
    chrome: { dirty, newTask: { open, setOpen } },
    state: { ...state, ...selection, runs, setRegistry, connection: 'connected' },
  } as unknown as PanelData;
  return { panel, selection };
}

function MentionHarness() {
  const { panel, selection } = useFixturePanel();
  const actions = useRepositoryActions(panel);
  const support = useTaskMentions(panel, actions);
  const { route } = panel;
  const target =
    route.view === 'queue' && route.run && route.repository
      ? { id: route.run, repository: route.repository }
      : null;
  return (
    <TaskMentionsProvider support={support}>
      <output data-testid="selected-project">{selection.selected}</output>
      <output data-testid="available-projects">{selection.repositories.join(',')}</output>
      <output data-testid="mention-route">{formatRoute(route)}</output>
      <Markdown text="Follow OTHER-8 to its waiting task." mentions />
      <QueueMentionTargetContext.Provider value={target}>
        <QueuePage
          api={api}
          queue={selection.queue}
          now={0}
          drafts={{}}
          onDraft={() => {}}
          onQueue={() => {}}
          onError={(message) => {
            throw new Error(message);
          }}
          onNewTask={() => {}}
        />
      </QueueMentionTargetContext.Provider>
    </TaskMentionsProvider>
  );
}

export function TaskMentionsFixture() {
  return (
    <TooltipProvider>
      <ConfirmProvider>
        <MentionHarness />
      </ConfirmProvider>
    </TooltipProvider>
  );
}
