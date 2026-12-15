import { Plus, Settings2 } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import type { BrowseDirectories } from '../../../features/repositories/index.ts';
import type { RepositoryView } from '../../../shared/api/types.ts';
import {
  hasFilter,
  noFilter,
  matchingProjects,
  type ProjectFilter,
} from '../../../shared/lib/catalog/projectOrganization.ts';
import { ProjectSelection } from './ProjectSelection.tsx';
import { useHotkey } from '../../../shared/lib/browser/hotkeys.ts';
import { formatRoute } from '../../../shared/lib/nav/route.ts';
import { repositoryLabel } from '../../../shared/lib/catalog/repositories.ts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '../../../shared/ui/overlays/dropdown-menu.tsx';

import { AddRepositoryDialog, AddFirstRepository, RepositoryTrigger } from './RepositoryParts.tsx';

export interface RepositoryChoice {
  /** Repositories to choose from, in display order. */
  repositories: string[];
  /** The path of each repository as shown (home directory as `~`); absent: the path itself. */
  paths?: ReadonlyMap<string, string>;
  /** The selected repository; null until the panel knows its own. */
  selected: string | null;
  /** Runs waiting for an answer, by repository. */
  waiting: ReadonlyMap<string, number>;
  onSelect: (repository: string) => void;
  /** Whether the mode «All projects» is on. */
  allProjects?: boolean;
  /** Turns the mode «All projects» on; absent: the menu has no such item. */
  onAllProjects?: (filter?: ProjectFilter) => void;
  registry?: RepositoryView[];
  filter?: ProjectFilter;
  /** Adds the repository of a path; rejects with the daemon's message when it refuses. */
  onAdd: (path: string) => Promise<void>;
  /** The folder browser of the path field. */
  browse: BrowseDirectories;
}

/** The group «Projects» of the settings, where every project is managed. */
const PROJECTS_LINK = formatRoute({
  view: 'settings',
  run: 'projects',
  group: 'global',
  step: null,
  tab: null,
});

/** The open state of the menu: the key `ctrl+p` opens it, and the search field takes the focus. */
function useOpenOnKey(
  enabled: boolean,
  search: RefObject<HTMLInputElement | null>,
): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useHotkey('ctrl+p', (event) => {
    if (!enabled) return;
    event.preventDefault();
    setOpen(true);
  });
  // the menu focuses itself on opening; the search takes the focus after it
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => search.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [open, search]);
  return [open, setOpen];
}

/** Picks the repository whose queue, configuration and pipelines the panel shows. */
export function RepositoryMenu({
  choice,
  compact = false,
}: {
  choice: RepositoryChoice;
  /** The top bar: the button is as wide as the name, which is cut when long. */
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const { repositories, selected, waiting } = choice;
  const adder = { onAdd: choice.onAdd, browse: choice.browse };
  const search = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useOpenOnKey(selected !== null, search);
  if (selected === null) return <AddFirstRepository compact={compact} {...adder} />;
  const all = choice.allProjects === true;
  const filter = choice.filter ?? noFilter;
  const filtered = hasFilter(filter);
  const included = filtered
    ? matchingProjects(choice.registry ?? [], filter).map((project) => project.path)
    : null;
  const name = filtered
    ? t('projects.filtered', { count: included?.length ?? 0 })
    : all
      ? t('nav.repositoryAll')
      : repositoryLabel(selected);
  const others = (included ?? repositories)
    .filter((path) => all || path !== selected)
    .reduce((sum, path) => sum + (waiting.get(path) ?? 0), 0);

  const trigger = (
    <RepositoryTrigger
      name={name}
      label={t('nav.repositoryCurrent', { name })}
      title={filtered ? [...filter.folders, ...filter.tags].join(', ') : all ? name : selected}
      all={all}
      others={others}
      compact={compact}
    />
  );
  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        {trigger}
        <DropdownMenuContent
          align="start"
          aria-label={t('nav.repository')}
          className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-[22rem] max-w-[calc(100vw-1rem)] overflow-y-auto"
        >
          <ProjectSelection choice={choice} search={search} />
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setAdding(true)}>
            <Plus aria-hidden />
            {t('nav.repositoryAdd')}
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href={PROJECTS_LINK} data-projects-link>
              <Settings2 aria-hidden />
              {t('nav.repositoryManage')}
            </a>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AddRepositoryDialog open={adding} onOpenChange={setAdding} {...adder} />
    </>
  );
}
