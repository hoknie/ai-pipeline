import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { commitTreeAs, type DeliveryIdentity } from '../authorship.ts';
import { changedFiles } from '../changes.ts';
import {
  CONFLICT_REASON,
  applyToWorktree,
  combinedChange,
  combinedPatch,
  probe,
} from '../patch.ts';
import { git, gitFailure, runGit } from '../runner.ts';
import { deliveryBlock } from '../user-state.ts';
import { commitAll, snapshotCommit, under } from '../workspace.ts';
import { deliverCommit } from './commit.ts';

export { CONFLICT_REASON } from '../patch.ts';

export interface GroupChange {
  group: string;
  from: string;
  to: string;
}

export type DeliveryMode = 'worktree' | 'commit' | 'branch';

export interface DeliveryRequest {
  repository: string;
  changes: GroupChange[];
  mode: DeliveryMode;
  force: boolean;
  message: string;
  branch: string;
  runRef: string;
  /** Paths git ignores that the run carries; never committed in commit mode. */
  include?: string[];
  /**
   * The server mode: the commit of a delivery is by the author of the run. A `branch` delivery
   * is then one commit with the tree of the run on top of `base`, not the history of the run.
   */
  identity?: DeliveryIdentity;
  /** The commit the run started from; where the commit of a `branch` delivery with an identity sits. */
  base?: string;
}

export type DeliveryOutcome =
  | {
      kind: 'applied';
      files: string[];
      conflicts: string[];
      commit: string | null;
      userEdits: string[];
    }
  | { kind: 'refused'; reason: string; files: string[]; conflict?: boolean };

function lines(text: string): string[] {
  return text === '' ? [] : text.split('\n');
}

export async function deliver(request: DeliveryRequest): Promise<DeliveryOutcome> {
  const { repository } = request;
  const include = request.include ?? [];
  const changes = request.changes.filter((change) => change.from !== change.to);
  const files = [
    ...new Set(
      (
        await Promise.all(changes.map((change) => changedFiles(repository, change.from, change.to)))
      ).flat(),
    ),
  ].sort();
  if (request.mode === 'branch') return deliverBranch(request, files);
  if (files.length === 0) {
    return { kind: 'applied', files, conflicts: [], commit: null, userEdits: [] };
  }
  const directory = mkdtempSync(join(tmpdir(), 'aip-deliver-'));
  try {
    const prepared = await combinedChange(repository, changes, directory);
    const patches = [prepared.file];
    const written = files.filter((file) => !under(file, include));
    if (request.mode !== 'commit' || written.length === 0)
      return await deliverWorktree(request, patches, files, written, include, directory);
    return await deliverCommit(request, prepared, patches, files, written, include, directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function deliverBranch(request: DeliveryRequest, files: string[]): Promise<DeliveryOutcome> {
  const { repository } = request;
  const commit =
    request.identity && request.base
      ? await commitTreeAs(
          repository,
          request.runRef,
          request.base,
          request.message,
          request.identity,
        )
      : null;
  await git(repository, 'branch', '-f', request.branch, commit ?? request.runRef);
  return { kind: 'applied', files, conflicts: [], commit, userEdits: [] };
}

/** Applies the merged result to the working tree of the user, without a commit. */
async function deliverWorktree(
  request: DeliveryRequest,
  patches: string[],
  files: string[],
  written: string[],
  include: string[],
  directory: string,
): Promise<DeliveryOutcome> {
  const { repository } = request;
  const block = await deliveryBlock(repository, [], written);
  if (block) return { kind: 'refused', reason: block.reason, files: block.files };
  if (!request.force) {
    const conflicts = await probe(repository, patches, directory, include);
    if (conflicts.length > 0) {
      return { kind: 'refused', reason: CONFLICT_REASON, files: conflicts, conflict: true };
    }
  }
  const conflicts = await applyToWorktree(repository, patches, directory, include);
  return { kind: 'applied', files, conflicts, commit: null, userEdits: [] };
}

export interface ResolveRequest {
  repository: string;
  /** Worktree of the resolver; recreated on every round. */
  worktree: string;
  changes: GroupChange[];
  include: string[];
  /** Ref that keeps the snapshot the resolver starts from. */
  baseRef: string;
}

export interface PreparedResolve {
  base: string;
  conflicts: string[];
}

/**
 * Snapshots the current working tree of the user, checks it out in the resolver worktree and
 * applies the changes there with a three-way merge, leaving conflict markers in place.
 */
export async function prepareResolve(request: ResolveRequest): Promise<PreparedResolve> {
  const { repository, worktree } = request;
  const base = await snapshotCommit(repository, true, request.include);
  await git(repository, 'update-ref', request.baseRef, base);
  if (existsSync(worktree)) {
    await runGit(repository, ['worktree', 'remove', '--force', worktree], { allowFailure: true });
    rmSync(worktree, { recursive: true, force: true });
    await git(repository, 'worktree', 'prune');
  }
  await git(repository, 'worktree', 'add', '--detach', worktree, base);
  const directory = mkdtempSync(join(tmpdir(), 'aip-resolve-'));
  try {
    const changes = request.changes.filter((change) => change.from !== change.to);
    if (changes.length > 0) {
      const patch = await combinedPatch(repository, changes, directory);
      const result = await runGit(worktree, ['apply', '--3way', patch], { allowFailure: true });
      if (result.code !== 0 && (await unmergedIn(worktree)).length === 0) {
        throw gitFailure(`patch does not apply: ${result.stderr.trim()}`);
      }
    }
    return { base, conflicts: await unmergedIn(worktree) };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function unmergedIn(worktree: string): Promise<string[]> {
  return lines(await git(worktree, 'diff', '--name-only', '--diff-filter=U')).sort();
}

const MARKER = /^(<{7}|>{7})( |$)|^={7}$/m;

/** Files among `files` of the worktree that still contain conflict markers. */
export function filesWithMarkers(worktree: string, files: string[]): string[] {
  return files.filter((file) => {
    const path = join(worktree, file);
    return existsSync(path) && MARKER.test(readFileSync(path, 'utf8'));
  });
}

/** Commits what the resolver left in its worktree; returns the commit, or `base` without changes. */
export async function commitResolve(
  worktree: string,
  base: string,
  include: string[],
): Promise<string> {
  return (await commitAll(worktree, 'aip: resolve delivery conflicts', null, include)) ?? base;
}
