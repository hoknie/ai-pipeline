import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { GroupChange } from './delivery/index.ts';
import { git, gitFailure, runGit } from './runner.ts';
import { LITERAL_PATHSPECS } from './user-state.ts';
import { existingPaths } from './workspace.ts';

/** Why a delivery refuses: its changes do not merge with the files of the user. */
export const CONFLICT_REASON = 'the changes conflict with your working tree';

async function patchFile(
  repository: string,
  change: GroupChange,
  directory: string,
): Promise<string> {
  const patch = (await runGit(repository, ['diff', '--binary', '-M', change.from, change.to]))
    .stdout;
  const path = join(directory, `${change.group}.patch`);
  writeFileSync(path, patch);
  return path;
}

export interface PreparedChange {
  /** Patch of every group, applied to the working tree of the user. */
  file: string;
  /** The commit the patch sits on. */
  base: string;
  /** The tree the patch produces out of `base`. */
  tree: string;
}

/**
 * One patch with the changes of every group, stacked in order on the base of the first one in a
 * temporary index. Applying the groups one by one to the user's tree loses every group after a
 * conflict: `git apply --3way` refuses a whole patch while the index holds an unmerged path.
 */
export async function combinedChange(
  repository: string,
  changes: GroupChange[],
  directory: string,
): Promise<PreparedChange> {
  const [first] = changes;
  if (!first) throw gitFailure('no changes to combine');
  if (changes.length === 1) {
    return {
      file: await patchFile(repository, first, directory),
      base: first.from,
      tree: await git(repository, 'rev-parse', `${first.to}^{tree}`),
    };
  }
  const environment = { GIT_INDEX_FILE: join(directory, 'combined.index') };
  await runGitWith(repository, ['read-tree', first.from], environment);
  for (const change of changes) {
    const patch = await patchFile(repository, change, directory);
    const result = await runGitWith(
      repository,
      ['apply', '--cached', '--3way', patch],
      environment,
      true,
    );
    if (result.code !== 0) {
      throw gitFailure(
        `the changes of group ${change.group} do not apply on top of the groups before it: ${result.stderr.trim()}`,
      );
    }
  }
  const tree = (await runGitWith(repository, ['write-tree'], environment)).stdout.trim();
  const patch = (await runGit(repository, ['diff', '--binary', '-M', first.from, tree])).stdout;
  const path = join(directory, 'combined.patch');
  writeFileSync(path, patch);
  return { file: path, base: first.from, tree };
}

/** The patch of `changes` as a file; for a worktree that gets every change at once. */
export async function combinedPatch(
  repository: string,
  changes: GroupChange[],
  directory: string,
): Promise<string> {
  return (await combinedChange(repository, changes, directory)).file;
}

/** The patch between two trees restricted to `paths`; null when nothing of them changed. */
export async function pathPatch(
  repository: string,
  base: string,
  tree: string,
  paths: string[],
  directory: string,
  name: string,
): Promise<string | null> {
  if (paths.length === 0) return null;
  const patch = (
    await runGit(repository, ['diff', '--binary', '-M', base, tree, '--', ...paths], {
      env: LITERAL_PATHSPECS,
    })
  ).stdout;
  if (patch === '') return null;
  const path = join(directory, `${name}.patch`);
  writeFileSync(path, patch);
  return path;
}

export interface PreparedTree {
  kind: 'ok' | 'conflict';
  /** Files of a patch that does not apply in three-way mode. */
  files: string[];
  tree: string;
}

/**
 * Applies `patches` to a temporary index of `base` and returns the resulting tree: the content a
 * delivery commits, without the working copy and the index of the user.
 */
export async function treeWith(
  repository: string,
  base: string,
  patches: (string | null)[],
  directory: string,
  name: string,
): Promise<PreparedTree> {
  const environment = { GIT_INDEX_FILE: join(directory, `${name}.index`) };
  await runGitWith(repository, ['read-tree', base], environment);
  for (const patch of patches) {
    if (patch === null) continue;
    const result = await runGitWith(
      repository,
      ['apply', '--cached', '--3way', patch],
      environment,
      true,
    );
    if (result.code !== 0) {
      const files = await unmerged(repository, environment);
      if (files.length > 0) return { kind: 'conflict', files, tree: '' };
      throw gitFailure(`patch does not apply: ${result.stderr.trim()}`);
    }
  }
  const tree = (await runGitWith(repository, ['write-tree'], environment)).stdout.trim();
  return { kind: 'ok', files: [], tree };
}

async function snapshotIndex(
  repository: string,
  path: string,
  include: string[],
): Promise<NodeJS.ProcessEnv> {
  const environment = { GIT_INDEX_FILE: path };
  await runGitWith(repository, ['read-tree', 'HEAD'], environment);
  await runGitWith(repository, ['add', '-A'], environment);
  const extra = existingPaths(repository, include);
  if (extra.length > 0)
    await runGitWith(repository, ['add', '-A', '-f', '--', ...extra], environment);
  return environment;
}

async function runGitWith(
  repository: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  allowFailure = false,
): Promise<{ code: number; stderr: string; stdout: string }> {
  return runGit(repository, args, { allowFailure, env });
}

function lines(text: string): string[] {
  return text === '' ? [] : text.split('\n');
}

async function unmerged(repository: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const output = (await runGitWith(repository, ['ls-files', '-u'], env)).stdout.trim();
  return [...new Set(lines(output).map((line) => line.split('\t')[1] ?? ''))]
    .filter(Boolean)
    .sort();
}

/** Files of `patches` that conflict with the index and working tree of the user. */
export async function probe(
  repository: string,
  patches: string[],
  directory: string,
  include: string[] = [],
): Promise<string[]> {
  const environment = await snapshotIndex(repository, join(directory, 'probe.index'), include);
  const conflicts = new Set<string>();
  for (const patch of patches) {
    const result = await runGitWith(
      repository,
      ['apply', '--3way', '--cached', patch],
      environment,
      true,
    );
    if (result.code !== 0) {
      const files = await unmerged(repository, environment);
      if (files.length === 0) throw gitFailure(`patch does not apply: ${result.stderr.trim()}`);
      for (const file of files) conflicts.add(file);
      break;
    }
  }
  return [...conflicts].sort();
}

/** Applies `patches` to the working tree of the user; returns the files left in conflict. */
export async function applyToWorktree(
  repository: string,
  patches: string[],
  directory: string,
  include: string[],
): Promise<string[]> {
  const conflicts = new Set<string>();
  for (const [index, patch] of patches.entries()) {
    const environment = await snapshotIndex(
      repository,
      join(directory, `apply-${index}.index`),
      include,
    );
    const result = await runGitWith(repository, ['apply', '--3way', patch], environment, true);
    if (result.code !== 0) {
      const files = await unmerged(repository, environment);
      if (files.length === 0) throw gitFailure(`patch does not apply: ${result.stderr.trim()}`);
      for (const file of files) conflicts.add(file);
    }
  }
  return [...conflicts].sort();
}
