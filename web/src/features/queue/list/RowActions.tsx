import { CirclePause, Eye, Loader2, Play, Undo2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useAccess } from '../../../shared/lib/access/useAccess.ts';
import { cn } from '../../../shared/lib/browser/cn.ts';
import { formatRoute } from '../../../shared/lib/nav/route.ts';
import { improvementsRoute } from '../../../shared/lib/nav/improvementsRoute.ts';
import type { QueueItemView, QueueView } from '../../../shared/api/types.ts';
import { draftOf, type QueueDraft } from '../QueueForm.tsx';
import { runNowTip } from './itemText.ts';
import { RowAction } from './RowParts.tsx';
import type { useQueueActions } from './useQueueActions.ts';
import { useImprovementAvailability } from '../../../shared/lib/improvements/availability.tsx';

/** The buttons of a row: edit, postpone, run now and remove. */
export function RowActions({
  item,
  queue,
  editing,
  postponed,
  actions,
  onDraft,
}: {
  item: QueueItemView;
  queue: QueueView;
  editing: QueueDraft | undefined;
  postponed: boolean;
  actions: ReturnType<typeof useQueueActions>;
  onDraft: (key: string, draft: QueueDraft | null) => void;
}) {
  const { t } = useTranslation();
  const access = useAccess(actions.apiOf(item), queue.repository);
  const off = !access.can('queue.edit', item.author?.id);
  const denied = access.hint('queue.edit', item.author?.id);
  const starting = actions.starting?.[item.id] === true;
  return (
    <span className="ml-auto flex shrink-0 gap-1" data-actions="">
      <ImprovementLink repository={queue.repository} id={item.id} />
      <RowAction
        label={editing ? t('queue.list.cancel') : t('queue.list.edit')}
        disabled={off}
        hint={denied}
        onClick={() => onDraft(`edit:${item.id}`, editing ? null : draftOf(item))}
      >
        {editing ? <Undo2 /> : <Eye />}
      </RowAction>
      <RowAction
        label={t('queue.list.postpone')}
        hint={denied ?? t('queue.list.activeHint')}
        disabled={off}
        pressed={postponed}
        className={cn('text-status-run hover:text-status-run', postponed && 'bg-status-run-bg')}
        onClick={() => void actions.setPostponed(item, !postponed)}
      >
        <CirclePause />
      </RowAction>
      <RowAction
        label={
          starting
            ? t('queue.list.starting')
            : item.hold === null
              ? t('queue.list.runNow')
              : t('queue.list.continue')
        }
        hint={denied ?? runNowTip(queue, item, t)}
        disabled={off}
        busy={starting}
        className="text-status-ok hover:text-status-ok"
        onClick={() => void actions.runNow(item)}
      >
        {starting ? (
          <Loader2 className="motion-safe:animate-spin" aria-hidden />
        ) : (
          <Play aria-hidden />
        )}
      </RowAction>
      <RowAction
        label={t('queue.list.remove')}
        hint={denied}
        disabled={off}
        className="text-status-err hover:text-status-err"
        onClick={() => void actions.remove(item)}
      >
        <X />
      </RowAction>
    </span>
  );
}

function ImprovementLink({ repository, id }: { repository: string; id: string }) {
  const { t } = useTranslation();
  if (useImprovementAvailability().status !== 'enabled') return null;
  return (
    <a
      className="self-center px-1 text-xs text-primary underline"
      href={formatRoute(improvementsRoute({ project: repository, sourceTask: id, period: 'all' }))}
    >
      {t('nav.improvements')}
    </a>
  );
}
