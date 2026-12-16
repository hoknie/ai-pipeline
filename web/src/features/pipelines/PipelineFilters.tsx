import { Bot, Tags } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { LevelFilterField } from '../specialists/index.ts';
import { ProjectFilter } from '../../shared/ui/forms/filters/ProjectFilter.tsx';
import { Input } from '../../shared/ui/forms/input.tsx';
import type { PipelineFilter, PipelineFilterOptions } from './pipelineFilters.ts';

import { FilterField } from '../../shared/ui/forms/filters/FilterField.tsx';

/** Search, level, tags and specialists of the pipelines list; chosen values are alternatives. */
export function PipelineFilters({
  filter,
  options,
  search,
  onFilter,
  onSearch,
  projectCounts,
}: {
  /** How many rows each choice of «Project» shows. */
  projectCounts?: ReadonlyMap<string, number>;
  filter: PipelineFilter;
  options: PipelineFilterOptions;
  search: string;
  onFilter: (filter: PipelineFilter) => void;
  onSearch: (search: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2">
      <Input
        type="search"
        aria-label={t('pipelines.filters.search')}
        placeholder={t('pipelines.filters.search')}
        value={search}
        onChange={(event) => onSearch(event.target.value)}
      />
      <LevelFilterField
        label={t('pipelines.filters.level')}
        value={filter.level}
        onChange={(level) => onFilter({ ...filter, level })}
      />
      <ProjectFilter
        options={options.projects}
        selected={filter.projects}
        counts={projectCounts}
        onChange={(projects) => onFilter({ ...filter, projects })}
      />
      {options.tags.length > 0 ? (
        <FilterField
          icon={Tags}
          label={t('pipelines.filters.tags')}
          selected={filter.tags}
          onChange={(tags) => onFilter({ ...filter, tags })}
          options={options.tags.map((tag) => ({
            value: tag.name,
            label: tag.name,
            group: tag.shared ? t('specialists.tags.shared') : t('specialists.tags.own'),
          }))}
          clearLabel={t('runs.list.clear')}
        />
      ) : null}
      {options.specialists.length > 0 ? (
        <FilterField
          icon={Bot}
          label={t('pipelines.filters.specialists')}
          selected={filter.specialists}
          onChange={(specialists) => onFilter({ ...filter, specialists })}
          options={options.specialists}
          clearLabel={t('runs.list.clear')}
        />
      ) : null}
    </div>
  );
}
