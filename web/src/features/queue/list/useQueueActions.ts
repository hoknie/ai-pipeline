import { useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { useConfirm } from '../../../shared/ui/overlays/confirm.tsx';
import { notifySuccess } from '../../../shared/lib/browser/notify.ts';
import type { QueueItemView, QueueView } from '../../../shared/api/types.ts';
import type { QueueDraft } from '../QueueForm.tsx';
import { dependents, unmet } from './links.tsx';
import { itemLabel, removeNotes } from './itemText.ts';
import type { ItemScope } from './itemScope.ts';
import type { QueueNotice } from './useQueueOrder.ts';

type EditFields = Parameters<
  Parameters<typeof import('../QueueForm.tsx').QueueForm>[0]['onSubmit']
>[0];

/** The body of an edit: a returned run keeps its task, only the predecessors and the variant can change. */
function editPayload(item: QueueItemView, fields: EditFields) {
  const after = fields.after !== undefined ? { after: fields.after } : {};
  if (item.run !== null) {
    return {
      ...after,
      ...(fields.variant !== undefined && fields.variant !== item.variant
        ? { variant: fields.variant }
        : {}),
    };
  }
  return {
    pipeline: fields.pipeline,
    ...(fields.variant !== undefined ? { variant: fields.variant } : {}),
    // Only a changed provider goes: an edit of other fields leaves it as it is.
    ...(fields.provider !== undefined && fields.provider !== item.provider
      ? { provider: fields.provider }
      : {}),
    ...(fields.task !== undefined ? { task: fields.task } : {}),
    ...(fields.groups !== undefined ? { groups: fields.groups } : {}),
    title: fields.title ?? null,
    autoDeliver: fields.autoDeliver ?? null,
    deliveryMode: fields.deliveryMode ?? null,
    ...(item.deliveryBranch != null || fields.deliveryBranch !== undefined
      ? { deliveryBranch: fields.deliveryBranch ?? null }
      : {}),
    tags: fields.tags ?? [],
    skip: fields.skip ?? [],
    ...after,
    ...(fields.links !== undefined ? { links: fields.links } : {}),
    ...(fields.uploads !== undefined ? { uploads: fields.uploads } : {}),
    ...(fields.detach !== undefined ? { detach: fields.detach } : {}),
  };
}

type Confirm = ReturnType<typeof useConfirm>;

/** The record without one key: the button state goes back after its request settles. */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _shown, ...rest } = record;
  return rest;
}

/** Asks before starting an item whose predecessors are not done. */
async function confirmUnmet(confirm: Confirm, t: TFunction, item: QueueItemView): Promise<boolean> {
  if (item.readiness === 'ready' || item.hold !== null) return true;
  return confirm({
    title: t('queue.list.unmetTitle'),
    description: t('queue.list.unmetText', {
      items: unmet(item)
        .map((ref) => ref.title || ref.id)
        .join(', '),
    }),
    confirmLabel: t('queue.list.runNow'),
    cancelLabel: t('queue.list.keep'),
  });
}

/** Removing, starting, postponing and editing an item; the failures go to the shared notice. */
export function useQueueActions(
  scope: ItemScope,
  onQueue: (queue: QueueView) => void,
  onDraft: (key: string, draft: QueueDraft | null) => void,
  notice: QueueNotice,
) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const { setMessage, refresh } = notice;
  const [started, setStarted] = useState<{ item: string; runId: string } | null>(null);
  // the shown state of the buttons while their request is on its way
  const [pending, setPending] = useState<Record<string, boolean>>({});
  // the items whose start request is in flight: the play button turns into a spinner and stays off
  const [starting, setStarting] = useState<Record<string, boolean>>({});
  const startInFlight = useRef(new Set<string>());
  const fail = (failure: unknown) => {
    setMessage((failure as Error).message);
    void refresh();
  };

  const remove = async (item: QueueItemView) => {
    const waiting = dependents(scope.queueOf(item), item.id);
    const notes = removeNotes(item, waiting, t);
    const yes = await confirm({
      title: t('queue.list.removeTitle', { item: itemLabel(item, t) }),
      ...(notes !== '' ? { description: notes } : {}),
      confirmLabel: t('queue.list.remove'),
      cancelLabel: t('queue.list.keep'),
      destructive: true,
    });
    if (!yes) return;
    setMessage(null);
    try {
      onQueue(await scope.apiOf(item).queueRemove(item.id));
      onDraft(`edit:${item.id}`, null);
      notifySuccess(t('queue.list.removed'));
    } catch (failure) {
      fail(failure);
    }
  };

  const runNow = async (item: QueueItemView) => {
    // A second click on the same row must not send a second request, even before React re-renders.
    if (startInFlight.current.has(item.id)) return;
    startInFlight.current.add(item.id);
    setStarting((current) => ({ ...current, [item.id]: true }));
    try {
      if (!(await confirmUnmet(confirm, t, item))) return;
      setMessage(null);
      const created = await scope.apiOf(item).queueRunNow(item.id);
      setStarted({ item: item.id, runId: created.runId });
      notifySuccess(t('queue.list.runStarted'));
      onDraft(`edit:${item.id}`, null);
      await refresh();
    } catch (failure) {
      fail(failure);
    } finally {
      startInFlight.current.delete(item.id);
      setStarting((current) => without(current, item.id));
    }
  };

  const setPostponed = async (item: QueueItemView, postponed: boolean) => {
    setPending((current) => ({ ...current, [item.id]: postponed }));
    setMessage(null);
    try {
      onQueue(await scope.apiOf(item).queueEdit(item.id, { postponed }));
    } catch (failure) {
      fail(failure);
    } finally {
      setPending((current) => without(current, item.id));
    }
  };

  const edit = async (item: QueueItemView, fields: EditFields) => {
    try {
      const view = await scope.apiOf(item).queueEdit(item.id, editPayload(item, fields));
      onQueue(view);
      onDraft(`edit:${item.id}`, null);
    } catch (failure) {
      // the item became a run: the form goes away with it, so the error stays here
      if (/unknown queue item/.test((failure as Error).message)) fail(failure);
      throw failure;
    }
  };
  return { started, pending, starting, remove, runNow, setPostponed, edit, apiOf: scope.apiOf };
}
