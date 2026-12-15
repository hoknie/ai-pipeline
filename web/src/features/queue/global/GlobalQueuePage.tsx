import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { Api } from '../../../shared/api/api.ts';
import type {
  GlobalQueueView,
  QueueView,
  RepositoryView,
  RunView,
} from '../../../shared/api/types.ts';
import type { QueueDraft } from '../QueueForm.tsx';
import { QueueControls } from '../QueueControls.tsx';
import { QueueList } from '../QueueList.tsx';
import { QueueRuns } from '../QueueRuns.tsx';
import { related } from '../list/links.tsx';
import { StopReason } from '../cards/StopReason.tsx';
import { QueueLinksContext } from '../list/links.tsx';
import { GlobalTakeFilter } from './GlobalTakeFilter.tsx';
import { asQueue, lineOf, globalScope, repositoryOf } from './asQueue.ts';
import { useProjectPipelines, useProjectTags } from './useProjectPipelines.ts';

function useHighlight(queue: QueueView) {
  const [highlight, setHighlight] = useState<string | null>(null);
  const chain = highlight === null ? null : related(queue, highlight);
  return { linked: chain !== null && chain.size > 1 ? chain : null, setHighlight };
}

// Access checks and form effects depend on a stable project client across row updates.
function useProjectApi(api: Api) {
  return useMemo(() => {
    const clients = new Map<string, Api>();
    return (repository: string) => {
      const client = clients.get(repository) ?? api.forRepository(repository);
      clients.set(repository, client);
      return client;
    };
  }, [api]);
}

/** The one queue of the global mode: the tasks and runs of all projects in one order. */
export default function GlobalQueuePage({
  api,
  queue,
  projects,
  projectPaths,
  runs = [],
  now,
  drafts = {},
  onDraft = () => undefined,
  onQueue,
  onNewTask,
  onError,
}: {
  api: Api;
  queue: GlobalQueueView;
  projectPaths?: ReadonlySet<string> | null;
  /** The enabled projects of the registry. */
  projects: readonly RepositoryView[];
  /** All runs of the panel: the parent choices of a task come from them. */
  runs?: RunView[];
  now: number;
  drafts?: Record<string, QueueDraft>;
  onDraft?: (key: string, draft: QueueDraft | null) => void;
  /** Takes the answer of the daemon to an action: in the global mode the global queue. */
  onQueue: (queue: QueueView | GlobalQueueView) => void;
  onNewTask: () => void;
  onError: (message: string) => void;
}) {
  const { t } = useTranslation();
  const shape = useMemo(() => asQueue(queue), [queue]);
  const { linked, setHighlight } = useHighlight(shape);
  const paths = useMemo(() => projects.map((entry) => entry.path), [projects]);
  const pipelines = useProjectPipelines(api, paths);
  useProjectTags(api, paths);
  const lines = useMemo(() => paths.map((path) => lineOf(queue, path)), [paths, queue]);
  const apiFor = useProjectApi(api);
  const scope = globalScope(apiFor, queue, pipelines, runs);
  const visible = projectPaths
    ? (entry: { id: string }) => projectPaths.has(repositoryOf(queue, entry.id))
    : undefined;
  const runRepository = (run: { id: string }) => repositoryOf(queue, run.id);
  return (
    <div className="flex w-full flex-col gap-4 p-4">
      <QueueControls {...{ api, onQueue, onError, onNewTask }} queue={shape} max={queue.max}>
        <GlobalTakeFilter {...{ api, queue, projects, pipelines, onQueue, onError }} />
      </QueueControls>
      <QueueLinksContext value={{ others: lines }}>
        <StopReason queue={shape} />
        <QueueRuns
          queue={shape}
          visible={visible}
          now={now}
          api={api}
          onQueue={onQueue}
          onError={onError}
          highlight={linked}
          repositoryOf={runRepository}
          projectOf={runRepository}
        />
        <section aria-label={t('queue.waitingLabel')}>
          <h3 className="mb-2 font-semibold">{t('queue.waiting')}</h3>
          <QueueList
            api={api}
            queue={shape}
            runs={runs}
            pipelines={null}
            now={now}
            drafts={drafts}
            onDraft={onDraft}
            onQueue={onQueue}
            scope={scope}
            visible={visible}
            highlight={linked}
            onHighlight={setHighlight}
          />
        </section>
      </QueueLinksContext>
    </div>
  );
}
