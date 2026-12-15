import { useTranslation } from 'react-i18next';

import type { GroupView } from '../../../../shared/api/types.ts';
import { Badge } from '../../../../shared/ui/feedback/badge.tsx';

type Plan = NonNullable<GroupView['unitPlan']>;
type Unit = Plan['units'][number];

const variants = {
  planned: 'outline',
  active: 'run',
  checking: 'warn',
  accepted: 'ok',
  blocked: 'err',
} as const;

function PlanUnit({ unit, current }: { unit: Unit; current: boolean }) {
  const { t } = useTranslation();
  return (
    <li aria-current={current ? 'step' : undefined} className="min-w-0 rounded-md border p-3">
      <div className="flex min-w-0 flex-col items-start gap-2 sm:flex-row sm:justify-between">
        <div className="min-w-0 break-words">
          <p className="text-xs text-muted-foreground">{unit.unitId}</p>
          <h4 className="text-sm font-medium">{unit.goal}</h4>
        </div>
        <Badge variant={variants[unit.status]} className="shrink-0">
          {t(`runs.unitPlan.status.${unit.status}`)}
        </Badge>
      </div>
      <p className="mt-3 text-xs font-medium text-muted-foreground">
        {t('runs.unitPlan.criteria')}
      </p>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm break-words">
        {unit.criteria.map((criterion, index) => (
          <li key={index}>{criterion}</li>
        ))}
      </ul>
      {unit.status === 'blocked' && unit.reason ? (
        <p className="mt-3 text-sm break-words text-destructive">
          <span className="font-medium">{t('runs.unitPlan.blockedReason')}: </span>
          {unit.reason}
        </p>
      ) : null}
    </li>
  );
}

/** The selected group's managed step, never a form or an inferred legacy plan. */
export function UnitPlan({ view, step }: { view: GroupView | null; step?: string | null }) {
  const { t } = useTranslation();
  const plan = view?.unitPlan;
  if (!plan || (step && step !== plan.stepId)) return null;
  return (
    <section aria-label={t('runs.unitPlan.label')} className="min-w-0 rounded-md border p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">{t('runs.unitPlan.label')}</h3>
        {plan.revision ? (
          <p className="min-w-0 text-xs break-words text-muted-foreground">
            {t('runs.unitPlan.revision', { revision: plan.revision })}
          </p>
        ) : null}
      </div>
      {plan.state === 'waiting' ? (
        <p className="mt-2 text-sm text-muted-foreground">{t('runs.unitPlan.waiting')}</p>
      ) : (
        <ol className="mt-3 grid min-w-0 gap-2">
          {plan.units.map((unit, index) => (
            <PlanUnit key={unit.unitId} unit={unit} current={index === plan.cursor} />
          ))}
        </ol>
      )}
    </section>
  );
}
