import { Bot, CircleDot, Cloud, FolderGit2, GitBranch, GitFork, Tags } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { RunView } from '../../../shared/api/types.ts';
import { Input } from '../../../shared/ui/forms/input.tsx';
import { FilterField, type FilterOption } from '../../../shared/ui/forms/filters/FilterField.tsx';
import { useFilterOptions } from './filterOptions.tsx';
import type { RunFilterKey, RunFilterState, RunScope } from './runFilter.ts';

const icons = {
  states: CircleDot,
  pipelines: GitBranch,
  variants: GitFork,
  specialists: Bot,
  tagIds: Tags,
  providers: Cloud,
  repositories: FolderGit2,
};

/** Search and the multiselect filters of the run list. */
export function RunFilters({
  runs,
  query,
  onQuery,
  filters,
  onFilters,
  scope,
  repository,
  repositoryPaths,
}: {
  runs: RunView[];
  query: string;
  onQuery: (query: string) => void;
  filters: RunFilterState;
  onFilters: (filters: RunFilterState) => void;
  /** Whose runs the list shows: those of the selected repository or of every one. */
  scope: RunScope;
  /** The selected repository; null until known. */
  repository: string | null;
  /** The path of each repository as shown; absent: the path itself. */
  repositoryPaths?: ReadonlyMap<string, string>;
}) {
  const { t } = useTranslation();
  const options = useFilterOptions({ runs, query, filters, scope, repository, repositoryPaths });
  const set = (key: RunFilterKey) => (values: string[]) => onFilters({ ...filters, [key]: values });
  const clear = t('runs.list.clear');
  const fields: [string, RunFilterKey, FilterOption[]][] = [
    [t('runs.list.state'), 'states', options.states],
    [t('runs.list.pipeline'), 'pipelines', options.pipelines],
    [t('runs.list.variant'), 'variants', options.variants],
    [t('runs.list.specialists'), 'specialists', options.specialists],
    [t('runs.list.tags'), 'tagIds', options.tags],
    [t('runs.list.provider'), 'providers', options.providers],
  ];
  if (scope === 'all') {
    fields.push([t('runs.list.repositories'), 'repositories', options.repositories]);
  }
  return (
    <div className="flex flex-col gap-2">
      <Input
        type="search"
        aria-label={t('runs.list.search')}
        placeholder={t('runs.list.search')}
        value={query}
        onChange={(event) => onQuery(event.target.value)}
      />
      {fields.map(([label, key, list]) => (
        <FilterField
          key={key}
          icon={icons[key]}
          label={label}
          options={list}
          selected={filters[key]}
          onChange={set(key)}
          clearLabel={clear}
        />
      ))}
    </div>
  );
}
