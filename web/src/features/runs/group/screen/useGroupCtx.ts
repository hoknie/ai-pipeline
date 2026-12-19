import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAccess } from '../../../../shared/lib/access/useAccess.ts';
import { useFollowEnd } from '../../../../shared/lib/browser/useFollowEnd.ts';
import { useManagedStep } from '../managed/useManagedStep.ts';

import { capabilities } from './capabilities.ts';
import type { GroupScreenProps } from './types.ts';
import {
  allowsLegacyGroupActions,
  useGroupAct,
  useGroupCommands,
  useGroupSkip,
  useGroupTabs,
  useGroupView,
  useStatusesMounted,
} from './useGroupParts.ts';

function useLogFollowEnd(section: HTMLElement | null, tab: string) {
  const watch = useFollowEnd(section);
  const stop = watch.stop;
  useEffect(() => {
    if (tab !== 'log') stop();
  }, [tab, stop]);
  return watch;
}

/** Everything the parts of the screen of a group read: the props, the loaded group, the commands. */
export function useGroupCtx(props: GroupScreenProps, section: HTMLElement | null = null) {
  const { api, runId, row, run, onError } = props;
  const { showUsage = false, deliverable = false } = props;
  const { t } = useTranslation();
  const version = `${row.status}/${row.step}/${row.round}/${row.diff?.added ?? ''}/${row.diffRevision ?? ''}/${row.delivery}/${row.usage?.inputTokens ?? ''}/${row.usage?.outputTokens ?? ''}/${run?.delivery.inProgress ?? ''}/${run?.delivery.finishedAt ?? ''}/${row.artifacts}/${row.artifactsRevision}`;
  const delivering = run?.delivery.inProgress ?? false;
  const groupRead = useGroupView(api, runId, row.slug, onError, props.connection);
  const { view, refresh, fence } = groupRead;
  const managed = useManagedStep(props, view, fence);
  const legacyGroupActions = allowsLegacyGroupActions(row, view, managed);
  const hasReceiptArtifacts = props.receipt !== undefined || managed.managed !== null;
  const caps = capabilities(row, deliverable, delivering);
  const legacyCancel =
    caps.cancel &&
    props.openAttempt === undefined &&
    fence !== null &&
    ('kind' in row ||
      (view?.cancelRoute === undefined ? legacyGroupActions : view.cancelRoute === 'legacy'));
  // P4 continuation uses the daemon-authorized Continue action, not a force/retry shortcut.
  if (!view || view.implementationContinuation) caps.retry = false;
  const { busy, act } = useGroupAct(onError, refresh);
  const tabs = useGroupTabs({
    api,
    runId,
    row,
    version,
    view,
    caps,
    hasReceiptArtifacts: hasReceiptArtifacts || managed.loading,
    hasAttachments: (run?.attachments.length ?? 0) > 0,
    hasLinks: !!run && !!props.linkChoices,
    addressTab: props.tab ?? null,
    onAddressTab: props.onTab,
    onError,
  });
  const title = 'kind' in row && row.kind !== 'action' ? t(`runs.system.${row.kind}`) : row.title;
  const access = useAccess(api, run?.repository ?? null, { connection: props.connection });
  const commands = useGroupCommands({
    api,
    runId,
    row,
    run,
    title,
    legacyCancel,
    cancelAllowed: access.can('run.cancel', run?.author?.id),
    cancelFence: fence,
    confirmationSignal: groupRead.confirmationSignal,
    act,
  });
  const watch = useLogFollowEnd(section, tabs.tab);
  const [forcing, setForcing] = useState(false);
  const [messaging, setMessaging] = useState<number | null>(null);
  return {
    ...props,
    showUsage,
    deliverable,
    onlyReplies: props.onlyReplies ?? false,
    view,
    busy,
    groupRead,
    act,
    caps,
    managed,
    legacyGroupActions,
    legacyCancel,
    hasReceiptArtifacts,
    delivering,
    access,
    title,
    tabs,
    watch,
    ...commands,
    skip: useGroupSkip(run, api, row, onError),
    statusesMounted: useStatusesMounted(showUsage),
    forcing,
    setForcing,
    messaging,
    setMessaging,
  };
}

export type GroupCtx = ReturnType<typeof useGroupCtx>;
