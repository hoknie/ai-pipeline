import type { RepositoryView } from '../../api/types.ts';

export type ProjectFilter = { folders: string[]; tags: string[] };
export const noFilter: ProjectFilter = { folders: [], tags: [] };

export function folderPaths(folder: string) {
  const paths: string[] = [];
  for (const part of folder.split('/')) paths.push(paths.length ? paths.at(-1) + '/' + part : part);
  return paths;
}

export function projectOptions(registry: readonly RepositoryView[]): ProjectFilter {
  const folders = new Set<string>();
  const tags = new Map<string, string>();
  for (const project of registry) {
    if (project.folder) for (const path of folderPaths(project.folder)) folders.add(path);
    for (const tag of project.tags ?? [])
      if (!tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
  }
  const compare = (a: string, b: string) => a.localeCompare(b);
  return { folders: [...folders].sort(compare), tags: [...tags.values()].sort(compare) };
}

export function hasFilter(filter: ProjectFilter) {
  return filter.folders.length > 0 || filter.tags.length > 0;
}

export function matchingProjects(registry: RepositoryView[], filter: ProjectFilter) {
  if (!hasFilter(filter)) return registry;
  const tags = new Set(filter.tags.map((tag) => tag.toLowerCase()));
  return registry.filter(
    (project) =>
      project.enabled &&
      (!filter.folders.length ||
        filter.folders.some(
          (path) => project.folder === path || project.folder?.startsWith(path + '/'),
        )) &&
      (!tags.size || project.tags?.some((tag) => tags.has(tag.toLowerCase()))),
  );
}
