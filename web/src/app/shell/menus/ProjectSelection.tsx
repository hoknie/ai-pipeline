import { Check } from 'lucide-react';
import { useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import {
  projectOptions,
  noFilter,
  hasFilter,
  matchingProjects,
  type ProjectFilter,
} from '../../../shared/lib/catalog/projectOrganization.ts';
import { repositoryMatches } from '../../../shared/lib/catalog/repositories.ts';
import { ProjectTabs, type ProjectTab } from '../../../shared/ui/forms/filters/ProjectTabs.tsx';
import { DropdownMenuItem } from '../../../shared/ui/overlays/dropdown-menu.tsx';
import type { RepositoryChoice } from './RepositoryMenu.tsx';
import { RepositoryList, RepositorySearch } from './RepositoryParts.tsx';

function Options({
  group,
  options,
  filter,
  onChange,
  query,
}: {
  filter: ProjectFilter;
  onChange: (value: ProjectFilter) => void;
  query: string;
  group: keyof ProjectFilter;
  options: string[];
}) {
  const chosen = filter[group];
  const values = [...new Set([...options, ...chosen])].filter((value) =>
    value.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const { t } = useTranslation();
  return (
    <div className="max-h-[calc(3.25rem*5.5)] overflow-y-auto overscroll-contain">
      {values.map((value) => {
        const active = chosen.includes(value);
        return (
          <DropdownMenuItem
            key={value}
            className="min-h-9"
            role="menuitemcheckbox"
            aria-checked={active}
            onSelect={(event) => {
              event.preventDefault();
              onChange({
                ...filter,
                [group]: active ? chosen.filter((item) => item !== value) : [...chosen, value],
              });
            }}
          >
            <span className="flex size-4 shrink-0 items-center justify-center rounded-sm border border-muted-foreground/60">
              {active && <Check className="text-primary" aria-hidden />}
            </span>
            <span className="truncate" title={value}>
              {value}
            </span>
          </DropdownMenuItem>
        );
      })}
      {!values.length && (
        <p className="px-2 py-1 text-xs text-muted-foreground">{t('projects.nothing')}</p>
      )}
    </div>
  );
}

type Props = { choice: RepositoryChoice; search: RefObject<HTMLInputElement | null> };

export function ProjectSelection({ choice, search }: Props) {
  const { t } = useTranslation();
  const { repositories, registry = [], onAllProjects, filter: applied = noFilter } = choice;
  const [filter, setFilter] = useState(applied);
  const [tab, setTab] = useState<ProjectTab>('projects');
  const [query, setQuery] = useState('');
  const options = projectOptions(registry.filter((project) => project.enabled));
  const grouped = onAllProjects && (hasFilter(options) || hasFilter(applied));
  const paths = hasFilter(filter)
    ? new Set(matchingProjects(registry, filter).map((entry) => entry.path))
    : null;
  const count = paths?.size ?? repositories.length;
  const shownPath = (path: string) => choice.paths?.get(path) ?? path;
  const matching = repositories.filter(
    (path) => (!paths || paths.has(path)) && repositoryMatches(path, shownPath(path), query),
  );
  return (
    <>
      {grouped && (
        <ProjectTabs
          inMenu
          tab={tab}
          filter={filter}
          onChange={(next) => {
            setTab(next);
            setQuery('');
            search.current?.focus();
          }}
        />
      )}
      <div className={grouped ? 'mt-1' : undefined}>
        <RepositorySearch
          ref={search}
          query={query}
          onQuery={setQuery}
          label={tab === 'projects' ? t('nav.repositorySearch') : t('picker.searchOnly')}
        />
      </div>
      {tab === 'projects' ? (
        <RepositoryList
          matching={matching}
          selected={hasFilter(applied) ? '' : choice.allProjects ? null : choice.selected}
          onAll={repositories.length > 0 && onAllProjects ? () => onAllProjects() : undefined}
          shownPath={shownPath}
          waiting={choice.waiting}
          onSelect={choice.onSelect}
        />
      ) : (
        <>
          <Options
            key={tab}
            group={tab}
            options={options[tab]}
            filter={filter}
            onChange={setFilter}
            query={query}
          />
          <p className="px-2 py-1 text-xs text-muted-foreground">{t('projects.selectionHint')}</p>
        </>
      )}
      {hasFilter(filter) && onAllProjects && (
        <div className="mt-1 flex gap-1">
          <DropdownMenuItem
            className="flex-1 justify-center bg-primary text-primary-foreground data-[highlighted]:bg-primary/85"
            disabled={!count}
            onSelect={() => onAllProjects(filter)}
          >
            {t('projects.showFiltered', { count })}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onAllProjects(noFilter)}>
            {t('projects.resetFilter')}
          </DropdownMenuItem>
        </div>
      )}
    </>
  );
}
