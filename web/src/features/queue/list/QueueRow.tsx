import { GripVertical } from 'lucide-react';
import { useRef, useState } from 'react';
import { useAccess } from '../../../shared/lib/access/useAccess.ts';
import { Sheet, SheetTrigger } from '../../../shared/ui/overlays/sheet.tsx';
import { useTranslation } from 'react-i18next';
import { useQueueMentionTarget } from '../../../shared/ui/forms/mentions/useQueueMentionTarget.ts';

import { cn } from '../../../shared/lib/browser/cn.ts';
import { taskNumber } from '../../../shared/lib/format.ts';
import type { QueueItemView, QueueView } from '../../../shared/api/types.ts';
import { TagChips } from '../../../shared/ui/feedback/TagChip.tsx';
import { PipelineBadge } from '../../../shared/ui/feedback/PipelineBadge.tsx';
import { VariantBadge } from '../../../shared/ui/feedback/VariantBadge.tsx';
import { draftOf, type QueueDraft } from '../QueueForm.tsx';
import { depth } from './links.tsx';
import type { ItemScope } from './itemScope.ts';
import { ProjectLabel } from './ProjectLabel.tsx';
import { itemLabel } from './itemText.ts';
import { RowActions } from './RowActions.tsx';
import { RowMeta, RowStatus } from './RowBadges.tsx';
import { EditSheet, RowDetails } from './RowDetails.tsx';
import type { QueueDrag } from './useQueueDrag.ts';
import type { useQueueActions } from './useQueueActions.ts';

export type RowProps = {
  scope: ItemScope;
  /** The whole queue of the page: the order and the links of the tasks. */
  queue: QueueView;
  item: QueueItemView;
  index: number;
  now: number;
  editing: QueueDraft | undefined;
  highlighted: boolean;
  onHighlight: (id: string | null) => void;
  drag: QueueDrag;
  actions: ReturnType<typeof useQueueActions>;
  onDraft: (key: string, draft: QueueDraft | null) => void;
};

function RowLine({
  props,
  linked,
  postponed,
  denied,
}: {
  props: RowProps;
  linked: boolean;
  postponed: boolean;
  denied: string | undefined;
}) {
  const { t } = useTranslation();
  const { item, index, scope } = props;
  const title = itemLabel(item, t);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <GripVertical className="size-4 shrink-0 cursor-grab text-muted-foreground" aria-hidden>
          <title>{t('queue.list.drag')}</title>
        </GripVertical>
        <span className="w-5 shrink-0 text-muted-foreground tabular-nums">{index + 1}</span>
        <span className="font-mono text-xs text-muted-foreground">{taskNumber(item.number)}</span>
        <SheetTrigger asChild>
          <button
            type="button"
            disabled={!!denied}
            aria-label={t('queue.list.edit')}
            aria-description={title}
            title={denied ?? title}
            className="min-w-0 flex-1 truncate rounded text-left font-medium enabled:cursor-pointer enabled:hover:text-primary"
          >
            {title}
          </button>
        </SheetTrigger>
      </div>
      <div className="order-last flex w-full min-w-0 flex-wrap items-center gap-1.5 pl-[3.25rem] @5xl:order-none @5xl:w-auto @5xl:max-w-[55%] @5xl:pl-0">
        {scope.projectOf ? <ProjectLabel repository={scope.projectOf(item)} /> : null}
        <PipelineBadge id={item.pipeline} name={item.pipelineName} />
        <VariantBadge id={item.variant} name={item.variantName} />
        <TagChips tags={item.tags ?? []} />
        <RowStatus item={item} postponed={postponed} linked={linked} />
        <RowMeta item={item} pipelines={scope.pipelinesOf(item)} now={props.now} />
      </div>
      <RowActions
        item={item}
        queue={scope.queueOf(item)}
        denied={denied}
        postponed={postponed}
        actions={props.actions}
      />
    </div>
  );
}

function useRowEditor(props: RowProps) {
  const { scope, item, editing } = props;
  const access = useAccess(scope.apiOf(item), scope.queueOf(item).repository);
  const denied = access.hint('queue.edit', item.author?.id);
  const [open, setOpen] = useState(false);
  const initial = useRef<QueueDraft | undefined>(undefined);
  const changeOpen = (next: boolean) => {
    if (next && denied) return;
    if (next && !editing) {
      initial.current = draftOf(item);
      props.onDraft(`edit:${item.id}`, initial.current);
    } else if (!next && editing === initial.current) {
      props.onDraft(`edit:${item.id}`, null);
    }
    setOpen(next);
  };
  return { open: open && !!editing && !denied, changeOpen, denied };
}

/** One item of the queue: its line, the buttons, and what hangs under it. */
export function QueueRow(props: RowProps) {
  const { t } = useTranslation();
  const { item, index, queue, scope, drag, editing, onHighlight } = props;
  const level = depth(queue, item.id);
  const postponed = props.actions.pending[item.id] ?? item.postponed === true;
  const linked = drag.dragging === null && props.highlighted;
  const { row, opened } = useQueueMentionTarget(item.id, scope.queueOf(item).repository);
  const { open, changeOpen, denied } = useRowEditor(props);
  return (
    <Sheet open={open} onOpenChange={changeOpen}>
      <li
        ref={row}
        className={cn(
          '@container rounded-lg border bg-card p-2.5',
          !denied && 'cursor-pointer hover:border-primary/60',
          level > 0 && 'border-l-4 border-l-primary/50',
          item.readiness === 'blocked' && 'border-destructive',
          linked && 'ring-2 ring-primary',
          opened && 'ring-2 ring-primary',
          drag.dragging === item.id && 'opacity-50',
          (postponed || item.filtered) && 'opacity-60',
          drag.drop?.index === index &&
            (drag.drop.after ? 'border-b-2 border-b-primary' : 'border-t-2 border-t-primary'),
        )}
        data-id={item.id}
        data-depth={level}
        data-highlighted={linked ? '' : undefined}
        style={level > 0 ? { marginLeft: `${level * 1.25}rem` } : undefined}
        tabIndex={0}
        onMouseEnter={() => drag.dragging === null && onHighlight(item.id)}
        onMouseLeave={() => onHighlight(null)}
        onFocus={() => drag.dragging === null && onHighlight(item.id)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onHighlight(null);
        }}
        draggable={!denied}
        onClick={(event) => {
          if (
            !(event.target as Element).closest(
              'a,button,input,textarea,select,[role="button"],[data-actions]',
            )
          )
            changeOpen(true);
        }}
        aria-label={`${index + 1}. ${itemLabel(item, t)}`}
        onDragStart={(event) => {
          if (denied || (event.target as Element).closest('a')) {
            event.preventDefault();
            return;
          }
          event.dataTransfer.setData('text/plain', item.id);
          event.dataTransfer.effectAllowed = 'move';
          onHighlight(null);
          drag.setDragging(item.id);
        }}
        onDragOver={(event) => drag.onDragOver(event, index)}
        onDrop={(event) => drag.onDrop(event, index)}
        onDragEnd={drag.onDragEnd}
        onKeyDown={(event) => {
          if (denied || event.currentTarget !== event.target) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            changeOpen(true);
          } else drag.onKeyDown(event, item, index);
        }}
      >
        <RowLine {...{ props, linked, postponed, denied }} />
        <RowDetails scope={scope} item={item} editing={open} actions={props.actions} />
      </li>
      {open && editing && <EditSheet {...props} editing={editing} />}
    </Sheet>
  );
}
