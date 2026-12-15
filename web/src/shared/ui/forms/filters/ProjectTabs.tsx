import { Folder, FolderGit2, Tags } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '../../../lib/browser/cn.ts';
import type { ProjectFilter } from '../../../lib/catalog/projectOrganization.ts';
import { DropdownMenuItem } from '../../overlays/dropdown-menu.tsx';

export type ProjectTab = 'projects' | keyof ProjectFilter;
const icons = { projects: FolderGit2, folders: Folder, tags: Tags };

type Props = {
  tab: ProjectTab;
  filter: ProjectFilter;
  onChange: (tab: ProjectTab) => void;
  inMenu?: boolean;
};

/** Keep the switch and search outside the scrollable list. */
export function ProjectTabs({ tab, filter, onChange, inMenu }: Props) {
  const { t } = useTranslation();
  const labels = {
    projects: t('queue.global.projects'),
    folders: t('projects.folders'),
    tags: t('projects.tags'),
  };
  return (
    <div className="grid grid-cols-[1.15fr_1fr_1fr] gap-0.5 rounded-lg bg-muted p-0.5">
      {(['projects', 'folders', 'tags'] as const).map((key) => {
        const Icon = icons[key];
        const count = key === 'projects' ? 0 : filter[key].length;
        const active = tab === key;
        const className = cn(
          'flex h-8 min-w-0 items-center justify-center gap-1 rounded-md px-1 text-xs font-medium outline-none focus-visible:ring-1 focus-visible:ring-primary [&_svg]:size-3.5',
          active
            ? 'bg-card text-primary shadow-sm data-[highlighted]:bg-card'
            : 'text-muted-foreground hover:bg-accent hover:text-foreground',
        );
        const content = (
          <>
            {!count && <Icon aria-hidden className="shrink-0" />}
            <span className="truncate">{labels[key]}</span>
            {count > 0 && (
              <span aria-hidden className="rounded-full bg-primary/15 px-1 text-primary">
                {count}
              </span>
            )}
          </>
        );
        if (inMenu)
          return (
            <DropdownMenuItem
              key={key}
              className={className}
              aria-current={active}
              onSelect={(event) => {
                event.preventDefault();
                onChange(key);
              }}
            >
              {content}
            </DropdownMenuItem>
          );
        return (
          <button
            key={key}
            type="button"
            className={className}
            aria-pressed={active}
            onClick={() => onChange(key)}
          >
            {content}
          </button>
        );
      })}
    </div>
  );
}
