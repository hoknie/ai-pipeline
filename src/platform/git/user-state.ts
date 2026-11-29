import { runGit } from './runner.ts';

/** Computed file names are literal pathspecs: git must not read `*`, `?` or `[` in them. */
export const LITERAL_PATHSPECS: NodeJS.ProcessEnv = { GIT_LITERAL_PATHSPECS: '1' };

/** A path of a delivery and every path that shares a file or a directory with it. */
function collides(path: string, delivered: string): boolean {
  return path === delivered || path.startsWith(`${delivered}/`) || delivered.startsWith(`${path}/`);
}

/** `paths` and their parent directories: the pathspecs that reach a delivered path and its ancestors. */
export function pathPrefixes(paths: string[]): string[] {
  const prefixes = new Set<string>();
  for (const path of paths) {
    let prefix = path;
    while (prefix !== '') {
      prefixes.add(prefix);
      const slash = prefix.lastIndexOf('/');
      prefix = slash < 0 ? '' : prefix.slice(0, slash);
    }
  }
  return [...prefixes].sort();
}

function colliding(entries: string[], delivered: string[]): string[] {
  return [
    ...new Set(entries.filter((entry) => delivered.some((path) => collides(entry, path)))),
  ].sort();
}

async function names(repository: string, args: string[]): Promise<string[]> {
  const output = (await runGit(repository, args, { env: LITERAL_PATHSPECS })).stdout;
  return output.split('\0').filter(Boolean);
}

/**
 * Paths among `files`, their parents or their children whose index entry differs from HEAD: staged
 * edits, additions, deletions and both sides of a staged rename. An unrelated staged entry is the
 * user's own work and does not appear here.
 */
export async function stagedPaths(repository: string, files: string[]): Promise<string[]> {
  if (files.length === 0) return [];
  const entries = await names(repository, [
    'diff',
    '--cached',
    '--name-only',
    '-z',
    '--no-renames',
    'HEAD',
    '--',
    ...pathPrefixes(files),
  ]);
  return colliding(entries, files);
}

/** Paths among `files` whose working copy differs from its index entry, deletions included. */
export async function unstagedPaths(repository: string, files: string[]): Promise<string[]> {
  if (files.length === 0) return [];
  const entries = await names(repository, [
    'diff',
    '--name-only',
    '-z',
    '--no-renames',
    '--',
    ...pathPrefixes(files),
  ]);
  return colliding(entries, files);
}

/**
 * Untracked or ignored paths under `paths` that a checkout of those paths would overwrite or have
 * to delete: an exact match, the contents of a directory delivered as a file, or a file where a
 * delivered path needs a directory (`p` untracked or ignored while the run creates `p/q`).
 */
export async function untrackedCollisions(repository: string, paths: string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  const prefixes = pathPrefixes(paths);
  const untracked = await names(repository, [
    'ls-files',
    '--others',
    '--exclude-standard',
    '-z',
    '--',
    ...prefixes,
  ]);
  const ignored = await names(repository, [
    'ls-files',
    '--others',
    '--ignored',
    '--exclude-standard',
    '-z',
    '--',
    ...prefixes,
  ]);
  return colliding([...untracked, ...ignored], paths);
}

/**
 * Paths among `files` whose index entry or working copy no longer matches HEAD. A delivery checks
 * them once more right before it moves the branch, so a change made while it prepared is not
 * overwritten.
 */
export async function lateChanges(repository: string, files: string[]): Promise<string[]> {
  const [staged, unstaged] = await Promise.all([
    stagedPaths(repository, files),
    unstagedPaths(repository, files),
  ]);
  return [...new Set([...staged, ...unstaged])].sort();
}

export interface DeliveryBlock {
  reason: string;
  files: string[];
}

/**
 * Why a delivery must not touch the user's working copy. A file the delivery commits must have no
 * staged and no working-tree changes: the commit takes the content of the run, not the user's. A
 * file the delivery writes must not exist untracked or ignored. Unrelated staged, unstaged,
 * untracked and ignored entries keep their place.
 */
export async function deliveryBlock(
  repository: string,
  committed: string[],
  written: string[],
): Promise<DeliveryBlock | null> {
  const staged = await stagedPaths(repository, committed);
  if (staged.length > 0)
    return { reason: 'the delivery commits files staged in your index', files: staged };
  const unstaged = await unstagedPaths(repository, committed);
  if (unstaged.length > 0)
    return { reason: 'the delivery commits files changed in your working tree', files: unstaged };
  const untracked = await untrackedCollisions(repository, written);
  if (untracked.length > 0)
    return {
      reason: 'the delivery changes files that are untracked or ignored in your working tree',
      files: untracked,
    };
  return null;
}

/** Whether HEAD already holds the content of `tree` for every one of `files`. */
export async function deliveryApplied(
  repository: string,
  tree: string,
  files: string[],
): Promise<boolean> {
  if (files.length === 0) return true;
  const output = (
    await runGit(
      repository,
      ['diff', '--name-only', '-z', '--no-renames', tree, 'HEAD', '--', ...files],
      { env: LITERAL_PATHSPECS },
    )
  ).stdout;
  return output === '';
}

/** Paths with staged or unstaged changes, additions, deletions and both sides of a rename. */
export async function dirtyPaths(repository: string): Promise<string[]> {
  const output = (
    await runGit(repository, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  ).stdout;
  const entries = output.split('\0');
  const paths: string[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index] ?? '';
    if (entry.length < 4) continue;
    paths.push(entry.slice(3));
    if (entry.startsWith('R') || entry.startsWith('C')) {
      paths.push(entries[index + 1] ?? '');
      index += 1;
    }
  }
  return paths.filter((path) => path !== '');
}
