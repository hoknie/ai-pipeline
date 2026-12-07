import { useTranslation } from 'react-i18next';
import type { ImprovementFilters } from '../../../shared/lib/nav/improvementsRoute.ts';
import { IMPROVEMENT_PERIODS } from '../../../shared/lib/nav/improvementsRoute.ts';
import { Button } from '../../../shared/ui/forms/button.tsx';
import { Input } from '../../../shared/ui/forms/input.tsx';
import { selectTriggerClass } from '../../../shared/ui/forms/select.tsx';

const stages = [
  'observed',
  'analyzing',
  'hypothesis',
  'generating',
  'candidate',
  'probing',
  'evaluated',
  'awaiting_decision',
  'waiting',
  'paused',
  'insufficient',
  'unsafe',
  'accepted',
  'rejected',
  'cancelled',
  'stale',
  'failed',
] as const;

export function ResearchFilters({
  filters,
  repositories,
  onChange,
}: {
  filters: ImprovementFilters;
  repositories: string[];
  onChange: (patch: Partial<ImprovementFilters>) => void;
}) {
  const { t } = useTranslation();
  return (
    <form
      className="grid grid-cols-2 gap-4 rounded-xl border bg-card p-4 xl:grid-cols-4"
      onSubmit={(event) => event.preventDefault()}
    >
      {(filters.sourceRun || filters.sourceTask) && (
        <SourceFilter filters={filters} onChange={onChange} />
      )}
      <label className="col-span-2 grid min-w-0 gap-2 text-xs font-medium text-muted-foreground xl:col-span-1">
        {t('improvements.project')}
        <select
          className={`${selectTriggerClass} text-foreground`}
          title={filters.project ?? ''}
          value={filters.project ?? ''}
          onChange={(e) => onChange({ project: e.target.value || null })}
        >
          <option value="">{t('improvements.chooseProject')}</option>
          {[...new Set([...repositories, ...(filters.project ? [filters.project] : [])])].map(
            (path) => (
              <option key={path} value={path}>
                {path.split('/').filter(Boolean).at(-1)} · {path}
              </option>
            ),
          )}
        </select>
      </label>
      <label className="grid min-w-0 gap-2 text-xs font-medium text-muted-foreground">
        {t('improvements.pipelineFilter')}
        <Input
          className="text-foreground"
          placeholder={t('improvements.all')}
          value={filters.pipeline ?? ''}
          onChange={(e) => onChange({ pipeline: e.target.value || null })}
        />
      </label>
      <label className="grid min-w-0 gap-2 text-xs font-medium text-muted-foreground">
        {t('improvements.statusFilter')}
        <select
          className={`${selectTriggerClass} text-foreground`}
          value={filters.status ?? ''}
          onChange={(e) => onChange({ status: e.target.value || null })}
        >
          <option value="">{t('improvements.all')}</option>
          {stages.map((stage) => (
            <option key={stage} value={stage}>
              {t(`improvements.stages.${stage}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="grid min-w-0 gap-2 text-xs font-medium text-muted-foreground">
        {t('improvements.window')}
        <select
          className={`${selectTriggerClass} text-foreground`}
          value={filters.period}
          onChange={(e) => onChange({ period: e.target.value as ImprovementFilters['period'] })}
        >
          {IMPROVEMENT_PERIODS.map((period) => (
            <option key={period} value={period}>
              {t(
                `improvements.${({ all: 'all', '7d': 'days7', '30d': 'days30', '90d': 'days90' } as const)[period]}`,
              )}
            </option>
          ))}
        </select>
      </label>
    </form>
  );
}

function SourceFilter({
  filters,
  onChange,
}: {
  filters: ImprovementFilters;
  onChange: (patch: Partial<ImprovementFilters>) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2 sm:col-span-2 xl:col-span-4">
      <span>
        {t('improvements.sourceFilter')}: {filters.sourceTask ?? filters.sourceRun}
      </span>
      <Button type="button" onClick={() => onChange({ sourceRun: null, sourceTask: null })}>
        {t('improvements.clearSource')}
      </Button>
    </div>
  );
}
