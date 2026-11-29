import { spawn } from 'node:child_process';
import { copyFileSync, realpathSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

import { errorMessage } from '../../errors/index.ts';
import type { DeliveryOutcome } from '../delivery/index.ts';
import { revisionEntries } from '../delivery/entries.ts';
import { installCheckout } from '../delivery/install.ts';
import { repositoryPath } from '../delivery/journal.ts';
import { unprovenPaths } from '../delivery/state.ts';
import { git, runGit } from '../runner.ts';
import { dirtyPaths, untrackedCollisions } from '../user-state.ts';
import { recordCheckout } from './recovery.ts';

export async function targetWorktree(repository: string, ref: string): Promise<string | null> {
  const entries = (await git(repository, 'worktree', 'list', '--porcelain', '-z')).split('\0\0');
  let local: string | null = null;
  for (const entry of entries) {
    const fields = entry.split('\0');
    if (!fields.includes(`branch ${ref}`)) continue;
    const path = fields.find((field) => field.startsWith('worktree '))!.slice(9);
    if (!sameWorktree(repository, path)) return path;
    local = path;
  }
  return local;
}

export function sameWorktree(left: string, right: string): boolean {
  try {
    return realpathSync(left) === realpathSync(right);
  } catch {
    // An unavailable registered worktree is still occupied, never the local checkout.
    return false;
  }
}

/** An open compare-and-swap transaction over the target branch and its delivery marker. */
interface TargetTransaction {
  /** The process id the journal records as the live owner of the delivery. */
  pid: number;
  /** Prepares the branch move; the git error when the branch or marker changed, else null. */
  prepare(): Promise<string | null>;
  /** Moves the branch and creates the marker; the git error on failure, else null. */
  move(): Promise<string | null>;
  /** Ends the transaction: stdin closes, the git process exits, the timer is cleared. */
  dispose(): Promise<void>;
}

async function openTransaction(
  repository: string,
  ref: string,
  marker: string,
  tip: string,
  commit: string,
): Promise<TargetTransaction> {
  const child = spawn('git', ['update-ref', '--stdin'], {
    cwd: repository,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let error = '';
  child.stderr.on('data', (data: Buffer) => (error += data.toString()));
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  const timer = setTimeout(() => child.kill(), 120_000);
  const answer = async (line: string, expect: string): Promise<string | null> => {
    child.stdin.write(line);
    if ((await lines.next()).value === expect) return null;
    return error.trim();
  };
  return {
    pid: child.pid ?? process.pid,
    prepare: async () => {
      child.stdin.write(`start\nupdate ${ref} ${commit} ${tip}\ncreate ${marker} ${commit}\nprepare\n`);
      if ((await lines.next()).value !== 'start: ok' || (await lines.next()).value !== 'prepare: ok')
        return `target branch changed during delivery; retry: ${error.trim()}`;
      return null;
    },
    move: () => answer('commit\n', 'commit: ok'),
    dispose: async () => {
      clearTimeout(timer);
      child.stdin.end();
      await exited;
    },
  };
}

/**
 * Advances a branch that is checked out in this working repository as one verified operation: the
 * branch is moved with a compare-and-swap transaction, and the index and the working files reach
 * the delivery commit through the same protected boundary a commit delivery uses. The two-tree
 * checkout writes a temporary index, never the user's one; its entries reach the user's index only
 * through `installCheckout`, which holds the index lock across its own check, the write and the
 * journal record. A path the user stages while the checkout runs is named and kept instead of
 * being silently absorbed by the branch move.
 */
export async function advanceCheckedOut(
  repository: string,
  ref: string,
  marker: string,
  tip: string,
  commit: string,
): Promise<DeliveryOutcome | null> {
  const transaction = await openTransaction(repository, ref, marker, tip, commit);
  try {
    const race = await transaction.prepare();
    if (race) return refusal(race);
    if ((await git(repository, 'symbolic-ref', '-q', 'HEAD')) !== ref)
      return refusal('the checked-out branch changed during delivery; retry');
    // A restored file can have new stat data but identical contents; refresh before checkout.
    await runGit(repository, ['update-index', '--refresh'], { allowFailure: true });
    // Both sides of a rename: a file the run renames away must be clean as well.
    const changed = (await git(repository, 'diff', '--name-only', '-z', '--no-renames', tip, commit))
      .split('\0')
      .filter(Boolean);
    const overlap = await refusedOverlap(repository, changed);
    if (overlap) return overlap;
    // Nothing to write: the branch move alone cannot lose or absorb a local state.
    if (changed.length === 0) {
      const failure = await transaction.move();
      return failure === null ? null : refusal(`target transaction failed; retry: ${failure}`);
    }
    return await checkoutAndInstall(repository, transaction, { ref, marker, tip, commit, changed });
  } finally {
    await transaction.dispose();
  }
}

/** Names the user's own edits that overlap the delivered paths, before anything is written. */
async function refusedOverlap(
  repository: string,
  changed: string[],
): Promise<DeliveryOutcome | null> {
  const dirty = await dirtyPaths(repository);
  const files = changed.filter((path) =>
    dirty.some(
      (edit) => edit === path || edit.startsWith(`${path}/`) || path.startsWith(`${edit}/`),
    ),
  );
  if (files.length)
    return {
      kind: 'refused',
      reason: 'the changes conflict with your working tree',
      files,
      conflict: true,
    };
  const collisions = await untrackedCollisions(repository, changed);
  if (collisions.length)
    return {
      kind: 'refused',
      reason: 'the delivery changes files that are untracked or ignored in your working tree',
      files: collisions,
    };
  return null;
}

/**
 * Runs the two-tree checkout into a temporary index and installs its entries into the user's index
 * under the lock, then moves the branch. Every finished path retires the journal; a stop leaves it
 * with the proof a retry needs to finish the same delivery.
 */
async function checkoutAndInstall(
  repository: string,
  transaction: TargetTransaction,
  paths: { ref: string; marker: string; tip: string; commit: string; changed: string[] },
): Promise<DeliveryOutcome | null> {
  const { ref, marker, tip, commit, changed } = paths;
  const token = randomBytes(16).toString('hex');
  const name = `aip-target-delivery-${token}.index`;
  const tempIndex = resolve(repository, await git(repository, 'rev-parse', '--git-path', name));
  const record = await recordCheckout(repository, {
    ref,
    marker,
    tip,
    commit,
    phase: 'prepared',
    checkout: { index: name, token },
    owner: transaction.pid,
  });
  copyFileSync(await repositoryPath(repository, 'index'), tempIndex);
  // Two-tree checkout refuses overwritten local edits and untracked files, before writing.
  const checkout = await runGit(repository, ['read-tree', '-m', '-u', tip, commit], {
    env: { GIT_INDEX_FILE: tempIndex },
    allowFailure: true,
  });
  if (checkout.code !== 0) {
    // Git refused before it wrote anything: a path that deviates from the tip was changed by
    // the user in this window and is named, while an unexplained failure only asks for a retry.
    const kept = await unprovenPaths(repository, { parent: tip, commit, files: changed });
    await record.clear();
    if (kept.length > 0)
      return {
        kind: 'refused',
        reason: `target checkout failed: ${checkout.stderr.trim()}; these files are yours and are kept: ${kept.join(', ')}`,
        files: kept,
        conflict: true,
      };
    return refusal(`target checkout failed; retry: ${checkout.stderr.trim()}`);
  }
  const original = await revisionEntries(repository, tip, changed);
  let installed;
  try {
    installed = await installCheckout(repository, { commit, files: changed }, {
      index: tempIndex,
      token,
      original,
      recorded: async () => {
        await record.recordInstalled();
      },
    });
  } catch (failure) {
    // The install was undone under the lock and the record is still `prepared`: the temporary
    // index stays, so a retry finishes the delivery instead of starting over.
    return refusal(
      `target delivery could not update your index: ${errorMessage(failure)}; retry`,
    );
  }
  if (installed.kind === 'late')
    return {
      kind: 'refused',
      reason: `the delivery found your own staged changes for its files: ${installed.files.join(', ')}`,
      files: installed.files,
      conflict: true,
    };
  if (installed.kind === 'busy')
    return refusal('the index is locked by another Git process; retry');
  if (installed.kind !== 'installed')
    return refusal(`target delivery could not update your index: ${installed.reason}`);
  const failure = await transaction.move();
  if (failure === null) {
    await record.clear();
    return null;
  }
  await runGit(repository, ['read-tree', '-m', '-u', commit, tip]);
  await record.clear();
  return refusal(`target transaction failed; working tree restored: ${failure}`);
}

function refusal(reason: string): Extract<DeliveryOutcome, { kind: 'refused' }> {
  return { kind: 'refused', reason, files: [] };
}
