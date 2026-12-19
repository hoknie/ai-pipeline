import { useTranslation } from 'react-i18next';

import type {
  ManagedLiveDiffView,
  ManagedStepView,
  ManagedUnitView,
} from '../../../../../../src/feature/runs/types/index.ts';
import { Button } from '../../../../shared/ui/forms/button.tsx';

function Handoff({ handoff }: { handoff: NonNullable<ManagedUnitView['handoff']> }) {
  const { t } = useTranslation();
  return (
    <details className="min-w-0 break-words">
      <summary className="cursor-pointer font-medium">
        {t('managedRun.historic', { seq: handoff.seq, revision: handoff.revision })}
      </summary>
      {handoff.paths ? (
        <>
          <p>{t('managedRun.historicFiles', { count: handoff.paths.length })}</p>
          <ul className="list-disc pl-5">
            {handoff.paths.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
        </>
      ) : (
        <p>{t('managedRun.historicUnavailable')}</p>
      )}
      {handoff.receiptIds.length ? (
        <p>{t('managedRun.handoffReceipts', { ids: handoff.receiptIds.join(', ') })}</p>
      ) : null}
    </details>
  );
}

export function ManagedUnits({ managed }: { managed: ManagedStepView }) {
  const { t } = useTranslation();
  if (managed.phase === 'awaiting-plan') return <p role="status">{t('managedRun.awaitingPlan')}</p>;
  if (managed.phase === 'unknown') return <p>{t('managedRun.historicalPlanUnknown')}</p>;
  return (
    <ol className="grid min-w-0 gap-2 text-sm">
      {managed.units.map((unit) => (
        <li
          key={unit.id}
          aria-current={unit.id === managed.currentUnitId ? 'step' : undefined}
          className="grid min-w-0 gap-1 rounded border p-2 break-words"
        >
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <h4 className="min-w-0 font-medium">{unit.goal ?? unit.id}</h4>
            <span>
              {unit.status === 'queued'
                ? t('status.queued')
                : t(`runs.unitPlan.status.${unit.status}`, { defaultValue: unit.status })}
            </span>
          </div>
          {unit.criteria.length > 0 ? (
            <>
              <p className="text-muted-foreground">{t('runs.unitPlan.criteria')}</p>
              <ul className="list-disc pl-5">
                {unit.criteria.map((criterion, i) => (
                  <li key={i}>{criterion}</li>
                ))}
              </ul>
            </>
          ) : null}
          {unit.reason ? <p>{unit.reason}</p> : null}
          {unit.handoff ? <Handoff handoff={unit.handoff} /> : null}
        </li>
      ))}
    </ol>
  );
}

export function ManagedLiveDiff({
  diff,
  stale,
  refresh,
}: {
  diff: ManagedLiveDiffView;
  stale: boolean;
  refresh: () => void;
}) {
  const { t, i18n } = useTranslation();
  const date = new Date(diff.readAt);
  const number = new Intl.NumberFormat(i18n.resolvedLanguage);
  return (
    <div className="grid min-w-0 gap-1 rounded border p-2 text-sm">
      <h4 className="font-medium">{t('managedRun.liveDiff.title')}</h4>
      <p className="text-muted-foreground">
        {t('managedRun.liveDiff.readAt')}{' '}
        <time dateTime={date.toISOString()}>
          {date.toLocaleString(i18n.resolvedLanguage, { timeZoneName: 'short' })}
        </time>
      </p>
      {diff.counts === null ? (
        <p>{t('managedRun.liveDiff.unknown')}</p>
      ) : (
        <dl className="grid gap-1">
          {(['total', 'staged', 'unstaged', 'untracked'] as const).map((key) => (
            <div key={key} className="flex flex-wrap justify-between gap-x-2">
              <dt>{t(`managedRun.liveDiff.${key}`)}</dt>
              <dd>{number.format(diff.counts![key])}</dd>
            </div>
          ))}
        </dl>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="justify-self-start"
        disabled={stale}
        onClick={refresh}
      >
        {t('managedRun.liveDiff.refresh')}
      </Button>
    </div>
  );
}

export function ManagedMetrics({ managed }: { managed: ManagedStepView }) {
  const { t, i18n } = useTranslation();
  const number = new Intl.NumberFormat(i18n.resolvedLanguage);
  const valueText = (value: number | null, key: string) => {
    if (value === null) return t('managedRun.unknown');
    return key.endsWith('Ms')
      ? t('managedRun.ms', { number: number.format(value) })
      : number.format(value);
  };
  const groups = [
    {
      title: t('managedRun.timeTitle'),
      metrics: (
        ['wallMs', 'activeMs', 'queueMs', 'pausedMs', 'inputTokens', 'outputTokens'] as const
      ).map(
        (key) => [key, t(`managedRun.time.${key}`), valueText(managed.time[key], key)] as const,
      ),
    },
    {
      title: t('managedRun.budgetTitle'),
      metrics: (['attempts', 'wallMs', 'agentMs', 'tokens'] as const).map(
        (key) => [key, t(`managedRun.budget.${key}`), valueText(managed.budget[key], key)] as const,
      ),
    },
  ];
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
      {groups.map(({ title, metrics }) => (
        <div key={title}>
          <h4 className="text-sm font-medium">{title}</h4>
          <dl className="mt-1 grid gap-1 text-sm">
            {metrics.map(([key, label, value]) => (
              <div key={key} className="flex flex-wrap justify-between gap-x-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}
