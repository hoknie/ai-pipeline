import { BookOpen, Brain, Cpu, SquareTerminal, Tags, Wrench } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { LIST_FIELDS, type FilterOptions, type SpecialistFilter } from './specialistFilters.ts';
import { ProjectFilter } from '../../shared/ui/forms/filters/ProjectFilter.tsx';
import { Input } from '../../shared/ui/forms/input.tsx';
import { LevelFilterField } from './LevelFilterField.tsx';

import { FilterField, type FilterOption } from '../../shared/ui/forms/filters/FilterField.tsx';

const icons = {
  runtimes: Cpu,
  models: Brain,
  skills: BookOpen,
  tools: Wrench,
  commands: SquareTerminal,
};

/** Search, level and the multiselects of the specialists list; chosen values are alternatives. */
export function SpecialistFilters({
  filter,
  options,
  search,
  onFilter,
  onSearch,
  projectCounts,
}: {
  /** How many rows each choice of «Project» shows; absent: no counts. */
  projectCounts?: ReadonlyMap<string, number>;
  filter: SpecialistFilter;
  options: FilterOptions;
  search: string;
  onFilter: (filter: SpecialistFilter) => void;
  onSearch: (search: string) => void;
}) {
  const { t } = useTranslation();
  const clear = t('runs.list.clear');
  const plain = (names: string[]): FilterOption[] =>
    names.map((name) => ({ value: name, label: name }));
  return (
    <div className="flex flex-col gap-2">
      <Input
        type="search"
        aria-label={t('specialists.filters.search')}
        placeholder={t('specialists.filters.search')}
        value={search}
        onChange={(event) => onSearch(event.target.value)}
      />
      <LevelFilterField
        label={t('specialists.filters.level')}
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
          label={t('specialists.filters.tags')}
          selected={filter.tags}
          onChange={(tags) => onFilter({ ...filter, tags })}
          options={options.tags.map((tag) => ({
            value: tag.name,
            label: tag.name,
            group: tag.shared ? t('specialists.tags.shared') : t('specialists.tags.own'),
          }))}
          clearLabel={clear}
        />
      ) : null}
      {LIST_FIELDS.filter((field) => options[field].length > 0).map((field) => (
        <FilterField
          key={field}
          icon={icons[field]}
          label={t(`specialists.filters.${field}`)}
          selected={filter[field]}
          onChange={(values) => onFilter({ ...filter, [field]: values })}
          options={plain(options[field])}
          clearLabel={clear}
        />
      ))}
    </div>
  );
}
