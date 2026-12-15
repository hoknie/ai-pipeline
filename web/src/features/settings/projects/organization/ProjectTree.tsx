import { ChevronRight, Folder, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RepositoryView } from '../../../../shared/api/types.ts';
import { cn } from '../../../../shared/lib/browser/cn.ts';
import { Badge } from '../../../../shared/ui/feedback/badge.tsx';
import { ProjectDot } from '../../../../shared/ui/feedback/ProjectDot.tsx';
import { Button } from '../../../../shared/ui/forms/button.tsx';
import { MoveProject, type Folders } from './ProjectFolders.tsx';
import { ProjectTag } from './ProjectTags.tsx';

type Props = {
  tree: Folders;
  projects: RepositoryView[];
  selected: string | null;
  go: (slug: string) => void;
  add: (folder: string) => void;
  search: string;
};

function ProjectRow({
  project,
  tree,
  go,
  selected,
}: Pick<Props, 'tree' | 'go' | 'selected'> & { project: RepositoryView }) {
  const { t } = useTranslation();
  const current = selected === project.slug;
  return (
    <li
      className={cn(
        'flex items-center gap-1 rounded-md border border-transparent hover:bg-accent',
        current && 'border-border bg-accent',
      )}
    >
      <button
        type="button"
        aria-current={current}
        title={project.path}
        draggable={!tree.busy && tree.folders.length > 0}
        onDragStart={(event) => {
          event.dataTransfer.setData('text/plain', project.slug);
          event.dataTransfer.effectAllowed = 'move';
          tree.drag(project);
        }}
        onDragEnd={() => tree.drag(null)}
        className="flex min-w-0 flex-1 flex-col gap-1 rounded-md px-2 py-1.5 text-left text-sm"
        onClick={() => go(project.slug)}
      >
        <span className="flex w-full items-center gap-1.5 font-medium">
          <ProjectDot color={project.color} />
          <span className="truncate">{project.label}</span>
          {project.waiting > 0 && (
            <Badge
              variant="warn"
              aria-label={t('nav.repositoryWaiting', { count: project.waiting })}
            >
              {project.waiting}
            </Badge>
          )}
        </span>
        <span className="flex w-full items-center gap-1.5 text-xs text-muted-foreground">
          {!project.enabled && <Badge variant="outline">{t('projects.disabled')}</Badge>}
          <span className="truncate">
            {project.slug} · {project.displayPath}
          </span>
        </span>
        {!!project.tags?.length && (
          <span className="flex max-w-full flex-wrap gap-1">
            {project.tags.map((tag) => (
              <ProjectTag key={tag} name={tag} />
            ))}
          </span>
        )}
      </button>
      <MoveProject project={project} tree={tree} />
    </li>
  );
}

type FolderRowProps = Pick<Props, 'tree' | 'add'> & {
  path: string;
  count: number;
  open: boolean;
  toggle: () => void;
  removable: boolean;
};

function FolderRow(props: FolderRowProps) {
  const { path, count, tree, add, open, toggle, removable } = props;
  const { t } = useTranslation();
  const [over, setOver] = useState(false);
  const source = tree.dragging;
  const accepts = source && (source.folder ?? '') !== path;
  const name = path.split('/').at(-1) || t('projects.root');
  const addLabel = t('projects.addInFolder', { name: path });
  const removeLabel = t('projects.removeFolder', { name: path });
  return (
    <div
      className={cn(
        'flex items-center rounded-md hover:bg-accent',
        accepts && 'bg-primary/5',
        accepts && over && 'ring-2 ring-primary',
      )}
      onDragOver={(event) => {
        if (accepts) {
          event.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        if (accepts) {
          if (!open) toggle();
          void tree.move(source, path);
        }
      }}
    >
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-2 text-sm font-medium"
        aria-expanded={open}
        onClick={toggle}
      >
        <ChevronRight
          aria-hidden
          className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
        />
        <Folder aria-hidden className="size-4 shrink-0 text-primary" />
        <span className="truncate" title={path}>
          {name}
        </span>
        <span className="ml-auto text-xs text-muted-foreground">{count}</span>
      </button>
      {removable && (
        <Button
          size="icon"
          variant="ghost"
          aria-label={removeLabel}
          title={removeLabel}
          onClick={() => tree.remove(path)}
        >
          <Trash2 aria-hidden />
        </Button>
      )}
      {path && (
        <Button
          size="icon"
          variant="ghost"
          aria-label={addLabel}
          title={addLabel}
          onClick={() => {
            if (!open) toggle();
            add(path);
          }}
        >
          <Plus aria-hidden />
        </Button>
      )}
    </div>
  );
}

type Branch = { path: string; projects: RepositoryView[]; children: Branch[]; count: number };

function buildTree({ tree, projects, search }: Props) {
  const root: Branch = { path: '', projects: [], children: [], count: 0 };
  const nodes = new Map<string, Branch>([['', root]]);
  const ensure = (path: string): Branch => {
    const existing = nodes.get(path);
    if (existing) return existing;
    const node: Branch = { path, projects: [], children: [], count: 0 };
    const slash = path.lastIndexOf('/');
    ensure(slash < 0 ? '' : path.slice(0, slash)).children.push(node);
    nodes.set(path, node);
    return node;
  };
  for (const path of tree.folders)
    if (path.toLowerCase().includes(search.toLowerCase())) ensure(path);
  for (const project of projects) ensure(project.folder ?? '').projects.push(project);
  function count(node: Branch): number {
    node.children.sort((a, b) => a.path.localeCompare(b.path));
    node.count = node.projects.length + node.children.reduce((n, child) => n + count(child), 0);
    return node.count;
  }
  count(root);
  return root;
}

function ProjectBranch({ node, props }: { node: Branch; props: Props }) {
  const { t } = useTranslation();
  const { tree, add, search } = props;
  const { path, projects, children, count } = node;
  const [open, setOpen] = useState(true);
  const rows = projects.length > 0 && (
    <ul
      aria-label={path ? t('projects.list') + '/' + path : t('projects.list')}
      className="flex flex-col gap-1"
    >
      {projects.map((project) => (
        <ProjectRow
          key={project.path}
          project={project}
          tree={tree}
          go={props.go}
          selected={props.selected}
        />
      ))}
    </ul>
  );
  const branches = children.map((child) => (
    <ProjectBranch key={child.path} node={child} props={props} />
  ));
  if (!path && !tree.folders.length) return rows;
  return (
    <>
      {!path && branches}
      <FolderRow
        {...{ path, count: path ? count : projects.length, tree, add, open }}
        toggle={() => setOpen(!open)}
        removable={!!path && !search && !count && !children.length}
      />
      {open && (
        <div className={cn('min-w-0', path && 'ml-3 border-l pl-1')}>
          {path && branches}
          {rows}
        </div>
      )}
    </>
  );
}

export function ProjectTree(props: Props) {
  const { t } = useTranslation();
  const node = buildTree(props);
  if (!node.count && !node.children.length)
    return (
      <p className="text-sm text-muted-foreground">
        {t(props.search ? 'projects.nothing' : 'projects.empty')}
      </p>
    );
  return (
    <ProjectBranch
      key={JSON.stringify([props.search, props.tree.folders])}
      node={node}
      props={props}
    />
  );
}
