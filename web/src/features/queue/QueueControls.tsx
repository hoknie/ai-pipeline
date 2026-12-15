import { useState, type ReactNode } from 'react';
import { Layers, Pause, Play, Plus, Settings2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { Api } from '../../shared/api/api.ts';
import { notifySuccess } from '../../shared/lib/browser/notify.ts';
import { formatRoute } from '../../shared/lib/nav/route.ts';
import { queueStateLabel } from '../../shared/lib/status.ts';
import type { QueueView } from '../../shared/api/types.ts';
import { Button } from '../../shared/ui/forms/button.tsx';

import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '../../shared/ui/overlays/dialog.tsx';
import { ParallelStepper, parseParallel } from './ParallelStepper.tsx';
import { Badge } from '../../shared/ui/feedback/badge.tsx';
import { StatusBadge } from '../../shared/ui/feedback/StatusBadge.tsx';

export function StartPause({
  api,
  queue,
  parsed,
  onQueue,
  onError,
  onDone,
  icons = false,
}: {
  api: Api;
  queue: QueueView;
  icons?: boolean;
  parsed: number | null;
  onQueue: (queue: QueueView) => void;
  onError: (message: string) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const busy =
    queue.status === 'running' || (queue.stop?.kind === 'limit' && queue.stop.autoResume);
  const canStart = queue.status === 'stopped' && (queue.items.length > 0 || queue.runs.length > 0);
  const act = async (work: () => Promise<QueueView>, done: string) => {
    try {
      onQueue(await work());
      onDone();
      notifySuccess(done);
    } catch (error) {
      onError((error as Error).message);
    }
  };
  return (
    <span className="flex gap-1">
      <Button
        variant="secondary"
        aria-label={t('queue.start')}
        title={t('queue.start')}
        size={icons ? 'icon' : 'default'}
        disabled={!canStart || parsed === null}
        onClick={() =>
          void act(
            () => api.queueStart(parsed !== queue.parallel ? (parsed ?? undefined) : undefined),
            t('queue.started'),
          )
        }
      >
        {icons ? <Play aria-hidden /> : t('queue.start')}
      </Button>
      <Button
        variant="outline"
        aria-label={t('queue.pause')}
        title={t('queue.pause')}
        size={icons ? 'icon' : 'default'}
        disabled={!busy}
        onClick={() => void act(() => api.queuePause(), t('queue.paused'))}
      >
        {icons ? <Pause aria-hidden /> : t('queue.pause')}
      </Button>
    </span>
  );
}

function QueueInfo({ queue, max }: { queue: QueueView; max: number | undefined }) {
  const { t } = useTranslation();
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('queue.controls.title')}
          title={t('queue.controls.title')}
        >
          <Settings2 aria-hidden />
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} className="gap-4">
        <DialogTitle>{t('queue.controls.title')}</DialogTitle>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Badge variant={queue.status === 'running' ? 'run' : 'mute'}>
            {queueStateLabel(queue.status, t)}
          </Badge>
          <span className="text-sm text-muted-foreground">
            {t('queue.runsPlaces', { taken: queue.runs.length, count: queue.parallel })}
          </span>
        </div>
        <dl className="grid grid-cols-2 gap-3 rounded-lg border bg-muted/40 p-3">
          <div>
            <dt className="text-sm text-muted-foreground">{t('queue.running')}</dt>
            <dd className="text-xl font-semibold">{queue.runs.length}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">{t('queue.waiting')}</dt>
            <dd className="text-xl font-semibold">{queue.items.length}</dd>
          </div>
        </dl>
        {max !== undefined && <p className="text-sm">{t('queue.global.max', { count: max })}</p>}
        <div className="space-y-1 text-sm">
          <h4 className="font-medium">{t('queue.filter.title')}</h4>
          <p className="text-muted-foreground">{t('queue.filter.help')}</p>
          {max !== undefined && (
            <p className="text-muted-foreground">{t('queue.global.projectsHelp')}</p>
          )}
        </div>
        <Button variant="outline" asChild>
          <a
            href={formatRoute({
              view: 'settings',
              run: 'queue',
              group: 'project',
              step: null,
              tab: null,
            })}
          >
            <Settings2 aria-hidden />
            {t('queue.controls.settings')}
          </a>
        </Button>
      </DialogContent>
    </Dialog>
  );
}

export function QueueControls({
  api,
  queue,
  max,
  onQueue,
  onError,
  onNewTask,
  children,
}: {
  api: Api;
  queue: QueueView;
  max?: number;
  onQueue: (queue: QueueView) => void;
  onError: (message: string) => void;
  onNewTask: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [parallel, setParallel] = useState<string | null>(null);
  return (
    <div className="@container min-w-0 rounded-xl border bg-card">
      <section
        aria-label={t('queue.controls.label')}
        className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5"
      >
        <div className="flex items-center gap-2">
          <Layers aria-hidden className="size-4 text-primary" />
          <h3 className="font-semibold">
            {t(max === undefined ? 'queue.controls.title' : 'queue.global.badge')}
          </h3>
          <StatusBadge status={queue.status} label={queueStateLabel(queue.status, t)} />
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <ParallelStepper
            compact
            api={api}
            queue={queue}
            text={parallel}
            onText={setParallel}
            onQueue={onQueue}
            onError={onError}
          />
          <div className="flex items-center gap-1 border-l pl-2">
            <Button
              size="icon"
              aria-label={t('queue.newTask')}
              title={t('queue.newTask')}
              onClick={onNewTask}
            >
              <Plus aria-hidden />
            </Button>
            <StartPause
              icons
              api={api}
              queue={queue}
              parsed={parseParallel(parallel ?? String(queue.parallel))}
              onQueue={onQueue}
              onError={onError}
              onDone={() => setParallel(null)}
            />
            <QueueInfo queue={queue} max={max} />
          </div>
        </div>
      </section>
      {children}
    </div>
  );
}
