import { useTranslation } from 'react-i18next';

import { Button } from '../../../../shared/ui/forms/button.tsx';
import type { GroupCtx } from '../screen/useGroupCtx.ts';
import { ManagedLiveDiff, ManagedMetrics, ManagedUnits } from './ManagedDetails.tsx';
import { OperatorControls } from './OperatorControls.tsx';
import type { ManagedRead } from './useManagedStep.ts';

function ManagedStatus({ managed }: { managed: NonNullable<ManagedRead['managed']> }) {
  const { t } = useTranslation();
  const code = managed.reasonCode;
  const reasonKey =
    code === 'awaiting-writer-exit'
      ? 'waiting_for_writer_exit'
      : code === 'awaiting-runtime-exit'
        ? 'waiting_for_runtime_exit'
        : code;
  return (
    <>
      <p className="text-sm">
        {t(managed.historical ? 'managedRun.historicalStatus' : 'managedRun.stepStatus', {
          status: t(`status.${managed.status}`, { defaultValue: managed.status }),
        })}
      </p>
      {managed.finalGate ? (
        <p className="text-sm">{t(`managedRun.finalGate.${managed.finalGate}`)}</p>
      ) : null}
      {reasonKey || managed.reason ? (
        <p className="text-sm">
          {reasonKey
            ? t(`runs.implementationContinuation.reasons.${reasonKey}`, {
                defaultValue: managed.reason ?? t('managedRun.unknown'),
              })
            : managed.reason}
        </p>
      ) : null}
      {managed.previousFailure ? (
        <p className="text-sm">
          <strong>
            {t('managedRun.previousFailure')} (
            {t('managedRun.seq', { seq: managed.previousFailure.seq })}):{' '}
          </strong>
          {managed.previousFailure.reason}
        </p>
      ) : null}
    </>
  );
}

export function ManagedReadNotice({ read }: { read: ManagedRead }) {
  const { t } = useTranslation();
  if (read.error)
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <p role="alert">{t(`managedRun.${read.error}`)}</p>
        <Button type="button" variant="outline" size="sm" onClick={read.refresh}>
          {t('managedRun.readAgain')}
        </Button>
      </div>
    );
  if (read.loading)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('managedRun.loading')}
      </p>
    );
  return null;
}

export function ManagedPanel({ ctx, read }: { ctx: GroupCtx; read: ManagedRead }) {
  const { t } = useTranslation();
  const { managed, result, scope } = read;
  if (ctx.receipt !== undefined) return null;
  if (!managed || !scope) return <ManagedReadNotice read={read} />;
  const decision = result?.decision;
  const escalation = result?.escalation;
  return (
    <section
      aria-label={t('managedRun.title')}
      className="grid min-w-0 gap-3 rounded-md border bg-card p-3 break-words"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h3 className="font-semibold">{t('managedRun.title')}</h3>
        {managed.planRevision ? (
          <p className="min-w-0 text-xs text-muted-foreground">
            {t('runs.unitPlan.revision', { revision: managed.planRevision })}
          </p>
        ) : null}
      </div>
      <ManagedStatus managed={managed} />
      {decision ? (
        <p className="text-sm">
          <strong>{t('managedRun.decision')}: </strong>
          {decision.reason}
        </p>
      ) : null}
      {escalation ? (
        <div className="grid gap-1 text-sm">
          <p>
            <strong>{t('managedRun.escalation')}: </strong>
            {escalation.reason}
          </p>
          <p>
            {t('managedRun.assignment', {
              requested:
                [escalation.requestedProvider, escalation.requestedModel]
                  .filter(Boolean)
                  .join(' / ') || t('managedRun.unknown'),
              actual:
                [escalation.actualProvider, escalation.actualModel].filter(Boolean).join(' / ') ||
                t('managedRun.unknown'),
            })}
          </p>
        </div>
      ) : null}
      <ManagedUnits managed={managed} />
      {ctx.openAttempt === undefined && managed.liveDiff ? (
        <ManagedLiveDiff diff={managed.liveDiff} stale={read.stale} refresh={read.refresh} />
      ) : null}
      {managed.claim ? (
        <div className="rounded border p-2 text-sm">
          <h4 className="font-medium">
            {t(managed.claim.accepted ? 'managedRun.acceptedReport' : 'managedRun.claim')}
          </h4>
          <p className="whitespace-pre-wrap break-words">{managed.claim.summary}</p>
        </div>
      ) : null}
      <ManagedMetrics managed={managed} />
      {ctx.openAttempt === undefined ? (
        <OperatorControls
          key={JSON.stringify([scope.runId, scope.group, scope.step])}
          api={ctx.api}
          scope={scope}
          managed={managed}
          currentAttempt={result?.attempt ?? null}
          confirmationFence={read.confirmationFence}
          confirmationSignal={ctx.groupRead.confirmationSignal}
          stale={read.stale}
          refresh={read.refresh}
        />
      ) : null}
    </section>
  );
}
