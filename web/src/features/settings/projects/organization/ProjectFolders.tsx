import { Check, Folder, FolderInput, FolderPlus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { RepositoryView } from '../../../../shared/api/types.ts';
import { usePreference } from '../../../../shared/lib/browser/preferences.ts';
import { folderPaths, projectOptions } from '../../../../shared/lib/catalog/projectOrganization.ts';
import { Button } from '../../../../shared/ui/forms/button.tsx';
import { Input } from '../../../../shared/ui/forms/input.tsx';
import { Label } from '../../../../shared/ui/forms/label.tsx';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '../../../../shared/ui/overlays/dialog.tsx';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../../../shared/ui/overlays/popover.tsx';
import type { ProjectActions } from '../ProjectForm.tsx';

// The registry stores folder membership on projects. Remember explicitly created empty folders here.
export function useProjectFolders(registry: RepositoryView[], actions: ProjectActions) {
  const [stored, store] = usePreference<string[]>('projects.folders', [], { shared: true });
  const created = Array.isArray(stored)
    ? stored.filter((path) => typeof path === 'string' && path.length > 0 && path.length <= 512)
    : [];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, drag] = useState<RepositoryView | null>(null);
  const assigned = projectOptions(registry).folders;
  const folders = [...new Set([...assigned, ...created.flatMap(folderPaths)])].sort((a, b) =>
    a.localeCompare(b),
  );
  const move = async (project: RepositoryView, path: string) => {
    drag(null);
    if (busy || (project.folder ?? '') === path) return;
    setBusy(true);
    setError(null);
    try {
      actions.onRegistry(
        await actions.api.updateRepository(project.path, { folder: path || null }),
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  return {
    folders,
    busy,
    error,
    dragging,
    drag,
    move,
    create: (path: string) => store([...created, path]),
    remove: (path: string) => store(created.filter((value) => value !== path)),
  };
}

export type Folders = ReturnType<typeof useProjectFolders>;

export function CreateFolder({ folders, create }: Pick<Folders, 'folders' | 'create'>) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          title={t('projects.newFolder')}
          aria-label={t('projects.newFolder')}
        >
          <FolderPlus aria-hidden />
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>{t('projects.newFolder')}</DialogTitle>
        <FolderForm
          folders={folders}
          create={(path) => {
            create(path);
            setOpen(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function FolderForm({ folders, create }: Pick<Folders, 'folders' | 'create'>) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [parent, setParent] = useState('');
  const path = [parent, name.trim()].filter(Boolean).join('/');
  const invalid =
    !!name.trim() &&
    (['.', '..'].includes(name.trim()) ||
      name.includes('/') ||
      path.length > 512 ||
      folders.includes(path));
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim() || invalid) return;
        create(path);
      }}
    >
      <Label htmlFor="folder-name">{t('projects.folderName')}</Label>
      <Input
        id="folder-name"
        value={name}
        required
        maxLength={512}
        aria-invalid={invalid}
        onChange={(event) => setName(event.target.value)}
      />
      {invalid && (
        <p role="alert" className="text-sm text-destructive">
          {t('projects.invalidFolder')}
        </p>
      )}
      {folders.length > 0 && (
        <>
          <Label htmlFor="folder-parent">{t('projects.parentFolder')}</Label>
          <select
            className="h-9 w-full rounded-md border border-input bg-card px-2 text-sm"
            id="folder-parent"
            value={parent}
            onChange={(event) => setParent(event.target.value)}
          >
            <option value="">{t('projects.root')}</option>
            {folders.map((folder) => (
              <option key={folder} value={folder}>
                {folder}
              </option>
            ))}
          </select>
        </>
      )}
      <Button type="submit" className="self-end" disabled={!name.trim() || invalid}>
        {t('projects.createFolder')}
      </Button>
    </form>
  );
}

export function MoveProject({ project, tree }: { project: RepositoryView; tree: Folders }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const label = t('projects.moveToFolder', { name: project.label });
  if (!tree.folders.length) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="text-muted-foreground"
          title={label}
          aria-label={label}
          disabled={tree.busy}
        >
          <FolderInput aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="max-h-72 overflow-y-auto p-1">
        <p className="truncate px-2 py-1.5 text-xs font-medium text-muted-foreground">{label}</p>
        {['', ...tree.folders].map((path) => {
          const current = path === (project.folder ?? '');
          return (
            <button
              key={path}
              type="button"
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent disabled:text-primary"
              disabled={current || tree.busy}
              onClick={() => {
                setOpen(false);
                void tree.move(project, path);
              }}
            >
              <Folder className="size-4 shrink-0" aria-hidden />
              <span className="truncate" title={path}>
                {path || t('projects.root')}
              </span>
              {current && <Check className="ml-auto size-4" aria-hidden />}
            </button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}
