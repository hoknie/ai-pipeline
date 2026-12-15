import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { QueueItemView, QueueView } from '../../../shared/api/types.ts';
import type { ItemScope } from './itemScope.ts';
import { moveId } from '../../../shared/lib/listOrder.ts';

export type QueueNotice = {
  message: string | null;
  setMessage: (message: string | null) => void;
  refresh: () => Promise<void>;
};

/** The shown order of the items (own moves first, the queue's truth after) and moving an item. */
export function useQueueOrder(
  scope: ItemScope,
  queue: QueueView,
  onQueue: (queue: QueueView) => void,
  notice: QueueNotice,
  /** Hides the items that do not pass; the hidden ones keep their places when the others move. */
  visible?: (item: QueueItemView) => boolean,
) {
  const { t } = useTranslation();
  const [order, setOrder] = useState<string[] | null>(null);
  const inFlight = useRef(false);
  // a new queue (an event, another client) is the truth, except while our own move is on its way
  useEffect(() => {
    if (!inFlight.current) setOrder(null);
  }, [queue.items]);

  const byId = new Map(queue.items.map((item) => [item.id, item]));
  const shown = (order ?? queue.items.map((item) => item.id))
    .map((id) => byId.get(id))
    .filter((item): item is QueueItemView => item !== undefined);
  for (const item of queue.items) if (!shown.includes(item)) shown.push(item);
  const listed = visible === undefined ? shown : shown.filter(visible);

  const target = (id: string, position: number) => moveTarget(shown, listed, id, position);
  const move = async (id: string, position: number) => {
    const absolute = target(id, position);
    if (absolute === null) return;
    const ids = shown.map((item) => item.id);
    setOrder(moveId(ids, ids.indexOf(id), absolute));
    notice.setMessage(null);
    inFlight.current = true;
    try {
      onQueue(
        await scope.apiOf(byId.get(id) as QueueItemView).queueEdit(id, { position: absolute }),
      );
    } catch (failure) {
      notice.setMessage(t('queue.list.moveFailed', { error: (failure as Error).message }));
      void notice.refresh();
    } finally {
      inFlight.current = false;
      setOrder(null);
    }
  };
  return {
    shown: listed,
    move,
    canMove: (id: string, position: number) => target(id, position) !== null,
  };
}

/** Queue indentation follows after. A parent can also be linked without blocking the child. */
function precedes(parent: QueueItemView, child: QueueItemView) {
  return (
    child.after.some((ref) => ref.kind === 'item' && ref.id === parent.id) ||
    child.links.some(
      (link) => link.id === parent.id && (link.kind === 'parent' || link.kind === 'blocked_by'),
    ) ||
    parent.linkedBy.some(
      (link) => link.id === child.id && (link.kind === 'parent' || link.kind === 'blocked_by'),
    )
  );
}

/** Convert a visible position to an absolute one, checking even rows hidden by the author filter. */
function moveTarget(all: QueueItemView[], listed: QueueItemView[], id: string, position: number) {
  const item = listed.find((row) => row.id === id);
  const target = listed[position - 1];
  if (!item || !target || item === target) return null;
  const from = all.indexOf(item);
  const to = all.indexOf(target);
  const blocked =
    from > to
      ? all.slice(to, from).some((row) => precedes(row, item))
      : all.slice(from + 1, to + 1).some((row) => precedes(item, row));
  return blocked ? null : to + 1;
}
