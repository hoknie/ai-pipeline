import { useTranslation } from 'react-i18next';
import type { ImprovementFilters } from '../../../shared/lib/nav/improvementsRoute.ts';
import { IMPROVEMENT_PERIODS } from '../../../shared/lib/nav/improvementsRoute.ts';
import { Button } from '../../../shared/ui/forms/button.tsx';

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
    <form className="flex flex-wrap gap-3" onSubmit={(event) => event.preventDefault()}>
      {(filters.sourceRun || filters.sourceTask) && (
        <div>
          <span>
            {t('improvements.sourceFilter')}: {filters.sourceTask ?? filters.sourceRun}
          </span>
          <Button type="button" onClick={() => onChange({ sourceRun: null, sourceTask: null })}>
            {t('improvements.clearSource')}
          </Button>
        </div>
      )}
      <label>
        {t('improvements.project')}
        <select
          value={filters.project ?? ''}
          onChange={(e) => onChange({ project: e.target.value || null })}
        >
          <option value="">{t('improvements.chooseProject')}</option>
          {[...new Set([...repositories, ...(filters.project ? [filters.project] : [])])].map(
            (path) => (
              <option key={path} value={path}>
                {path}
              </option>
            ),
          )}
        </select>
      </label>
      <label>
        {t('improvements.pipelineFilter')}
        <input
          value={filters.pipeline ?? ''}
          onChange={(e) => onChange({ pipeline: e.target.value || null })}
        />
      </label>
      <label>
        {t('improvements.statusFilter')}
        <select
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
      <label>
        {t('improvements.window')}
        <select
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
