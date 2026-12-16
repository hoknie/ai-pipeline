import { FolderGit2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { RepositoryView } from '../../../shared/api/types.ts';
import {
  hasFilter,
  matchingProjects,
  noFilter,
  projectOptions,
} from '../../../shared/lib/catalog/projectOrganization.ts';
import { ProjectDot } from '../../../shared/ui/feedback/ProjectDot.tsx';
import { Button } from '../../../shared/ui/forms/button.tsx';
import { FilterField, type FilterOption } from '../../../shared/ui/forms/filters/FilterField.tsx';
import { FilterList } from '../../../shared/ui/forms/filters/FilterList.tsx';
import { ProjectTabs, type ProjectTab } from '../../../shared/ui/forms/filters/ProjectTabs.tsx';

type Props = {
  projects: readonly RepositoryView[];
  selected: string[];
  onChange: (paths: string[]) => Promise<boolean>;
  disabled: boolean;
};

function projectRows(projects: readonly RepositoryView[]): FilterOption[] {
  return projects.map((entry) => ({
    value: entry.path,
    label: entry.label,
    keywords: [entry.slug, entry.displayPath, entry.path].join(' '),
    render: (
      <span className="flex min-w-0 items-center gap-1.5">
        <ProjectDot color={entry.color ?? 'gray'} />
        <span className="truncate">{entry.label}</span>
      </span>
    ),
  }));
}

function projectLook(projects: readonly RepositoryView[]) {
  const colorOf = new Map(projects.map((entry) => [entry.path, entry.color ?? 'gray']));
  return { icon: (value: string) => <ProjectDot color={colorOf.get(value) ?? 'gray'} /> };
}

type ListProps = Props & { rows: FilterOption[]; listId: string };

function ProjectList({ projects, rows, listId, selected, onChange, disabled }: ListProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<ProjectTab>('projects');
  const [filter, setFilter] = useState(noFilter);
  const enabled = projects.filter((project) => project.enabled);
  const options = projectOptions(enabled);
  const matches = hasFilter(filter) ? matchingProjects(enabled, filter) : [];
  const labels = {
    projects: t('queue.global.projects'),
    folders: t('projects.folders'),
    tags: t('projects.tags'),
  };
  const apply = async () => {
    if (!matches.length || disabled) return;
    if (await onChange(matches.map((project) => project.path))) {
      setFilter(noFilter);
      setTab('projects');
    }
  };
  return (
    <div className="flex max-h-[var(--radix-popover-content-available-height)] w-[22rem] max-w-[90vw] flex-col">
      {hasFilter(options) && (
        <div className="p-1">
          <ProjectTabs tab={tab} filter={filter} onChange={setTab} />
        </div>
      )}
      <FilterList
        key={tab}
        listId={listId}
        label={labels[tab]}
        selected={tab === 'projects' ? selected : filter[tab]}
        options={tab === 'projects' ? rows : options[tab].map((value) => ({ value, label: value }))}
        onChange={(values) => {
          if (tab === 'projects') void onChange(values);
          else setFilter({ ...filter, [tab]: values });
        }}
        disabled={disabled}
        clearLabel={t('queue.filter.clear')}
      />
      {tab !== 'projects' && (
        <div className="grid gap-2 border-t p-2">
          <p className="text-xs text-muted-foreground">{t('projects.selectionHint')}</p>
          <Button disabled={disabled || !matches.length} onClick={() => void apply()}>
            {t('queue.global.selectProjects', { count: matches.length })}
          </Button>
        </div>
      )}
    </div>
  );
}

export function QueueProjectPicker(props: Props) {
  const { t } = useTranslation();
  const rows = projectRows(props.projects.filter((p) => p.enabled));
  return (
    <FilterField
      inline
      icon={FolderGit2}
      label={t('queue.global.projects')}
      options={rows}
      selected={props.selected}
      look={projectLook(props.projects)}
      disabled={props.disabled}
      clearLabel={t('queue.filter.clear')}
      chipLimit={2}
      onChange={(values) => void props.onChange(values)}
      renderList={(listId) => <ProjectList {...props} rows={rows} listId={listId} />}
    />
  );
}
