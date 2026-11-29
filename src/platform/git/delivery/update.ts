import { copyFileSync, rmSync } from 'node:fs';

import { errorMessage } from '../../errors/index.ts';
import { git, runGit } from '../runner.ts';
import { revisionEntries } from './entries.ts';
import { repositoryPath } from './journal.ts';
import { installCheckout } from './install.ts';
import {
  changedPaths,
  refreshClean,
  revertIndex,
  unprovenPaths,
  type DeliveryPaths,
} from './state.ts';

export type { DeliveryPaths };

export interface HeadState {
  /** The branch HEAD points at; null when HEAD is detached. */
  branch: string | null;
  commit: string;
}

export type PublishResult =
  | { kind: 'published'; commit: string }
  | {
      kind: 'refused';
      reason: string;
      files: string[];
      /** Whether the index and the working files provably hold `parent` again. */
      restored: boolean;
    };

/** The temporary index and lock a delivery owns while it checks out and installs its files. */
export interface CheckoutPlan {
  /** Absolute path of the temporary index the two-tree checkout writes. */
  index: string;
  /** Content of the index lock that owns the install. */
  token: string;
  /** Records the installed checkout in the journal before the branch moves. */
  recorded: () => Promise<void>;
}

const STALE = 'the branch changed during delivery; retry';
const LATE = 'your index or working tree changed during the delivery; retry';
const UNRESTORED = 'the delivery could not restore your index after the checkout; retry';
const OWNED = 'another Git process is using the index; retry';

export async function readHead(repository: string): Promise<HeadState> {
  const branch = await runGit(repository, ['symbolic-ref', '-q', 'HEAD'], { allowFailure: true });
  const commit = await git(repository, 'rev-parse', 'HEAD^{commit}');
  return { branch: branch.code === 0 ? branch.stdout.trim() : null, commit };
}

export function sameHead(left: HeadState, right: HeadState): boolean {
  return left.branch === right.branch && left.commit === right.commit;
}

function stale(): PublishResult {
  return { kind: 'refused', reason: STALE, files: [], restored: true };
}

function refusal(reason: string, files: string[], restored: boolean): PublishResult {
  return { kind: 'refused', reason, files, restored };
}

/**
 * Publishes a delivery as one verified operation: the index and the files of the run move to
 * `next.commit`, the branch is moved with a compare-and-swap and HEAD must still name that branch
 * throughout. A refusal reports whether the restore is confirmed: only then may its record be
 * retired; otherwise the journal and the temporary index stay and the retry finishes the delivery.
 *
 * The two-tree checkout writes a temporary index, never the user's one: its copy is taken from the
 * checked entries, so a path the user stages while the checkout runs cannot pass for its work, and
 * the finished file proves later that this checkout ran. The entries reach the user's index only
 * through `installCheckout`, which holds the index lock across its own check, the write and the
 * phase record.
 */
export async function publishPaths(
  repository: string,
  expected: HeadState,
  next: HeadState,
  paths: DeliveryPaths,
  checkout: CheckoutPlan,
): Promise<PublishResult> {
  if (!sameHead(await readHead(repository), expected)) return stale();
  // Refresh stat data before the check: a path refreshed after it was checked could otherwise be
  // written into the index by the refresh itself. The refresh only touches stat data, and the
  // check right after it sees any edit the user made in the meantime.
  await refreshClean(repository, paths.files);
  const late = await changedPaths(repository, paths.parent, paths.files);
  if (late.length > 0) return refusal(LATE, late, true);
  // The entries of `parent` are the only state the install accepts: taken from the commit, they
  // cannot be racingly replaced by a staging of the user the way a live index read could.
  const original = await revisionEntries(repository, paths.parent, paths.files);
  discardCheckout(repository, checkout.index);
  copyFileSync(await repositoryPath(repository, 'index'), checkout.index);
  const moved = await runGit(repository, ['read-tree', '-m', '-u', paths.parent, paths.commit], {
    env: { GIT_INDEX_FILE: checkout.index },
    allowFailure: true,
  });
  if (moved.code !== 0) {
    // Git refused before it wrote the index, and a working copy equal to the run files proves
    // nothing: the user may have written exactly that content while the checkout could not start.
    // Such a path is kept and named, never rewritten from the commit it may not come from.
    discardCheckout(repository, checkout.index);
    const kept = await unprovenPaths(repository, paths);
    if (kept.length > 0)
      return refusal(
        `the delivery could not update your working tree: ${moved.stderr}; these files are yours and are kept`,
        kept,
        false,
      );
    return refusal(
      `the delivery could not update your working tree: ${moved.stderr}; retry`,
      [],
      true,
    );
  }
  let installed;
  try {
    installed = await installCheckout(repository, paths, {
      index: checkout.index,
      token: checkout.token,
      original,
      recorded: checkout.recorded,
    });
  } catch (error) {
    // The install was undone under the lock and the record is still `prepared`: the temporary
    // index stays, so a retry finishes the delivery instead of starting over.
    return refusal(`the delivery could not update your index: ${errorMessage(error)}`, [], false);
  }
  if (installed.kind === 'late') return refusal(LATE, installed.files, false);
  if (installed.kind === 'busy') return refusal(`the index is locked: ${OWNED}`, [], false);
  if (installed.kind === 'inconsistent')
    return refusal(
      `the delivery could not update your index: ${installed.reason}`,
      paths.files,
      false,
    );
  return await advanceBranch(repository, expected, next, paths);
}

/**
 * Moves the branch from `parent` to `commit` with a compare-and-swap while HEAD still names it.
 * Every step that finds HEAD elsewhere reverts the index and the files, so another branch that a
 * user switched to never keeps a staged patch of the delivery and never reports its commit.
 */
export async function advanceBranch(
  repository: string,
  expected: HeadState,
  next: HeadState,
  paths: DeliveryPaths,
): Promise<PublishResult> {
  if (!sameHead(await readHead(repository), expected))
    return (await revertIndex(repository, paths))
      ? stale()
      : refusal(UNRESTORED, paths.files, false);
  const updated = await runGit(
    repository,
    ['update-ref', next.branch ?? 'HEAD', paths.commit, paths.parent],
    { allowFailure: true },
  );
  if (updated.code !== 0)
    return (await revertIndex(repository, paths))
      ? stale()
      : refusal(UNRESTORED, paths.files, false);
  if (sameHead(await readHead(repository), next))
    return { kind: 'published', commit: paths.commit };
  const restored = await revertIndex(repository, paths);
  const rolledBack = await rollbackRef(repository, next.branch, paths.commit, paths.parent);
  if (!restored || !rolledBack)
    return refusal(
      'the branch changed during delivery; the delivery commit is published, retry to finish it',
      paths.files,
      false,
    );
  return stale();
}

async function rollbackRef(
  repository: string,
  branch: string | null,
  commit: string,
  parent: string,
): Promise<boolean> {
  const result = await runGit(repository, ['update-ref', branch ?? 'HEAD', parent, commit], {
    allowFailure: true,
  });
  return result.code === 0;
}

/** Removes the working files and the lock of a temporary index the delivery no longer needs. */
function discardCheckout(repository: string, index: string): void {
  for (const stale of [index, `${index}.lock`, `${index}.install`, `${index}.install.lock`])
    rmSync(stale, { force: true });
}
