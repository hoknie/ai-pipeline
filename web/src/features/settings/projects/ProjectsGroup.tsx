import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { RepositoryView } from '../../../shared/api/types.ts';
import { Alert } from '../../../shared/ui/feedback/alert.tsx';
import { Button } from '../../../shared/ui/forms/button.tsx';
import { Input } from '../../../shared/ui/forms/input.tsx';
import { SplitPage } from '../../../shared/ui/layout/EntryList.tsx';
import { useConfirm } from '../../../shared/ui/overlays/confirm.tsx';
import { NewProjectForm } from './NewProjectForm.tsx';
import { CreateFolder, useProjectFolders } from './organization/ProjectFolders.tsx';
import { ProjectTree } from './organization/ProjectTree.tsx';
import { ProjectForm, type ProjectActions } from './ProjectForm.tsx';
import { NEW_PROJECT, projectMatches, sortedProjects } from './projectDraft.ts';

export interface ProjectsGroupProps extends Omit<ProjectActions, 'onSlug'> {
  registry: RepositoryView[];
  /** The slug of the open project, `new` for the form of a new one, or null. */
  selected: string | null;
  onSelect: (slug: string | null) => void;
}

/** The list on the left: «Add project», the search and every project, disabled ones too. */
function ProjectsSide({
  registry,
  selected,
  go,
  actions,
  add,
}: {
  actions: ProjectActions;
  add: (folder: string) => void;
  registry: RepositoryView[];
  selected: string | null;
  go: (slug: string | null) => void;
}) {
  const { t } = useTranslation();
  const tree = useProjectFolders(registry, actions);
  const [search, setSearch] = useState('');
  const shown = sortedProjects(registry).filter((project) => projectMatches(project, search));
  return (
    <>
      <div className="flex gap-2">
        <Button className="flex-1" onClick={() => add('')}>
          <Plus />
          {t('projects.add')}
        </Button>
        <CreateFolder
          folders={tree.folders}
          create={(path) => {
            tree.create(path);
            setSearch('');
          }}
        />
      </div>
      {tree.error && <Alert variant="destructive">{tree.error}</Alert>}
      <Input
        type="search"
        value={search}
        aria-label={t('projects.search')}
        placeholder={t('projects.search')}
        onChange={(event) => setSearch(event.target.value)}
      />
      <ProjectTree
        tree={tree}
        projects={shown}
        selected={selected}
        go={go}
        add={add}
        search={search.trim()}
      />
    </>
  );
}

/** The group «Projects» of the shared tab: every project of the registry and its form. */
export function ProjectsGroup(props: ProjectsGroupProps) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const { registry, selected, onSelect, dirty } = props;
  const [folder, setFolder] = useState('');
  const go = async (slug: string | null, target = '') => {
    if (slug === NEW_PROJECT && selected === slug) {
      setFolder(target);
      return;
    }
    if (slug === selected) return;
    if (
      dirty.current &&
      !(await confirm({
        title: t('settings.editor.leaveTitle'),
        description: t('settings.editor.leaveDescription'),
        confirmLabel: t('settings.editor.leave'),
        cancelLabel: t('settings.editor.stay'),
        destructive: true,
      }))
    )
      return;
    dirty.current = false;
    setFolder(target);
    onSelect(slug);
  };
  const actions: ProjectActions = {
    ...props,
    onSlug: (slug) => onSelect(slug),
    onRemove: async (path) => {
      const removed = await props.onRemove(path);
      if (removed) onSelect(null);
      return removed;
    },
  };
  const project = registry.find((entry) => entry.slug === selected);
  return (
    <SplitPage
      side={
        <ProjectsSide
          actions={actions}
          add={(path) => void go(NEW_PROJECT, path)}
          registry={registry}
          selected={selected}
          go={(slug) => void go(slug)}
        />
      }
    >
      {selected === NEW_PROJECT ? (
        <NewProjectForm folder={folder} registry={registry} actions={actions} />
      ) : project ? (
        <ProjectForm registry={registry} key={project.path} project={project} actions={actions} />
      ) : (
        <p className="text-sm text-muted-foreground">{t('projects.choose')}</p>
      )}
    </SplitPage>
  );
}
