import { existsSync } from 'node:fs';

import { gitFailure, runGit } from '../runner.ts';
import {
  blockedWorkingState,
  indexEntries,
  revisionEntries,
  sameEntry,
  workingState,
  workingValue,
  type Entry,
  type WorkingState,
} from './entries.ts';
import {
  advanceDelivery,
  deliveryRunning,
  forgetDelivery,
  removeOwnIndexLock,
  repositoryPath,
  type DeliveryJournal,
  type PendingDelivery,
} from './journal.ts';
import { errorMessage } from '../../errors/index.ts';
import { advanceBranch, readHead } from './update.ts';
import { installCheckout } from './install.ts';
import { revertDelivery, unprovenPaths, type DeliveryPaths } from './state.ts';

export type ResumeResult =
  | { kind: 'applied'; commit: string; pending: PendingDelivery }
  | { kind: 'refused'; reason: string; files: string[] }
  | { kind: 'restart' };

/**
 * Finishes a commit delivery a stop interrupted, or reports that nothing of it is published and
 * the delivery must run from the start. The phases of the journal say what may have happened: the
 * index and the working files are touched only when they provably still hold the delivery, so a
 * finished delivery never overrides later edits or re-staging by the user.
 */
export async function resumeDelivery(
  repository: string,
  pending: PendingDelivery,
): Promise<ResumeResult> {
  const journal = pending.journal;
  if (deliveryRunning(journal))
    throw gitFailure('a delivery of this repository is in progress; retry');
  const paths: DeliveryPaths = {
    parent: journal.parent,
    commit: journal.commit,
    files: journal.files,
  };
  // The recovery may only continue on the branch the delivery prepared on. A stop leaves the
  // index and the files of that branch, and another checked-out branch must neither finish the
  // run, receive its staged patch nor lose the record that belongs to the original branch.
  const head = await readHead(repository);
  if (head.branch !== journal.branch)
    return {
      kind: 'refused',
      reason:
        'an interrupted delivery of this run is pending on another branch; check out its branch and retry the delivery',
      files: [],
    };
  if (journal.phase === 'published') {
    // HEAD, the index and the files hold the delivery; only the include paths are left, and the
    // caller repeats them. A branch that no longer holds the commit is the user's own history.
    if (!(await published(repository, pending))) {
      await forgetDelivery(repository, pending);
      return { kind: 'restart' };
    }
    return { kind: 'applied', commit: journal.commit, pending };
  }
  // The two-tree checkout runs before the branch update: once the branch holds the commit, the
  // index and the files were moved by the delivery, and anything else in them is a later change of
  // the user. Finish such a delivery without touching either, so a reverted and re-staged file
  // stays exactly as the user left it.
  if (await published(repository, pending)) {
    const advanced = await advanceDelivery(repository, pending, 'published');
    return { kind: 'applied', commit: journal.commit, pending: advanced };
  }
  if (journal.phase === 'prepared') return await preparedRecovery(repository, pending);
  // A stop between the journal's `update` record and the release of the index lock leaves this
  // delivery's own lock behind. The phase proves the delivery installed its entries; the lock
  // with this delivery's token proves that no Git process wrote the index since that stop, so it
  // is removed as the artifact of the stop it is and the recovery goes on. A lock of anyone else
  // is respected: the index is not touched while its owner is alive.
  if (
    journal.checkout !== undefined &&
    !(await removeOwnIndexLock(repository, journal.checkout.token))
  )
    return {
      kind: 'refused',
      reason: 'the index is locked: another Git process is using the index; retry',
      files: [],
    };
  const state = await indexState(repository, paths);
  if (state.kind === 'changed')
    return {
      kind: 'refused',
      reason: 'the interrupted delivery of this run finds your index changed for its files',
      files: state.files,
    };
  if (state.kind === 'delivered') {
    // The checkout happened but the branch did not move: put the paths back before the delivery
    // runs from the start.
    const reverted = await revertDelivery(repository, paths);
    if (!reverted.reverted)
      return {
        kind: 'refused',
        reason: 'the interrupted delivery has your own content staged for the files of the run',
        files: reverted.files,
      };
    await forgetDelivery(repository, pending);
    return { kind: 'restart' };
  }
  // The index still holds the commit before the delivery, so nothing proves which writer left the
  // working files: the checkout may have written them, or the user may have written the same bytes.
  // A path that is not the parent state is kept and named instead of being rewritten from the
  // commit, because that would turn a later edit of the user into a silent loss.
  return await keptOrRestart(repository, pending);
}

/**
 * Continues a delivery whose record never reached its checkout phase. The temporary index named by
 * the record proves whether the two-tree checkout of this delivery ran: only it writes that file,
 * and only a completed checkout leaves the entries of the delivery in it. With that proof the
 * delivery is finished under the index lock; without it nothing of it is published and a retry
 * starts over unless every path provably holds the commit before the run.
 */
async function preparedRecovery(
  repository: string,
  pending: PendingDelivery,
): Promise<ResumeResult> {
  const journal = pending.journal;
  const paths: DeliveryPaths = {
    parent: journal.parent,
    commit: journal.commit,
    files: journal.files,
  };
  const [original, delivered] = await Promise.all([
    revisionEntries(repository, journal.parent, journal.files),
    revisionEntries(repository, journal.commit, journal.files),
  ]);
  const completed =
    journal.checkout !== undefined && (await checkoutCompleted(repository, journal, delivered));
  if (!completed) return await keptOrRestart(repository, pending);
  // The checkout wrote the working files; what a path holds now says who touched it since.
  const work = await Promise.all(journal.files.map((file) => workingState(repository, file)));
  const state = classifyCheckout(journal.files, work, original, delivered);
  if (state.kept.length > 0 || (state.putBack.length > 0 && state.written > 0))
    return {
      kind: 'refused',
      reason: 'the interrupted delivery has your own content in the files of the run',
      files: state.kept.length > 0 ? state.kept : state.putBack,
    };
  if (state.changed > 0 && state.written === 0) {
    // The user put every delivered file back: nothing of the checkout is left to finish.
    await forgetDelivery(repository, pending);
    return { kind: 'restart' };
  }
  return await finishCheckout(repository, pending, paths, original);
}

/**
 * Sorts the delivered paths of a proven checkout: a path that holds neither the delivery nor the
 * commit before it is the user's (`kept`); a changed path the user put back is `putBack`; a path
 * the run does not change is counted on both sides. `written` counts the changed paths that still
 * hold the delivery, `changed` all the paths the run changes. Shared with the checked-out target
 * branch recovery, whose interrupted checkout leaves the same states.
 */
export function classifyCheckout(
  files: string[],
  work: WorkingState[],
  original: (Entry | null)[],
  delivered: (Entry | null)[],
): { kept: string[]; putBack: string[]; changed: number; written: number } {
  const kept: string[] = [];
  const putBack: string[] = [];
  let changed = 0;
  let written = 0;
  for (const [position, file] of files.entries()) {
    const state = work[position]!;
    const value = workingValue(state);
    if (
      blockedWorkingState(state) ||
      (!sameEntry(value, delivered[position] ?? null) &&
        !sameEntry(value, original[position] ?? null))
    ) {
      kept.push(file);
      continue;
    }
    if (sameEntry(original[position] ?? null, delivered[position] ?? null)) continue;
    changed += 1;
    if (sameEntry(value, delivered[position] ?? null)) written += 1;
    else putBack.push(file);
  }
  return { kept, putBack, changed, written };
}

/** Installs the proven checkout of an interrupted delivery and moves the branch after it. */
async function finishCheckout(
  repository: string,
  pending: PendingDelivery,
  paths: DeliveryPaths,
  original: (Entry | null)[],
): Promise<ResumeResult> {
  const journal = pending.journal;
  const checkout = journal.checkout!;
  let current = pending;
  let installed;
  try {
    installed = await installCheckout(repository, paths, {
      index: await repositoryPath(repository, checkout.index),
      token: checkout.token,
      original,
      recorded: async () => {
        current = await advanceDelivery(repository, current, 'update');
      },
    });
  } catch (error) {
    return {
      kind: 'refused',
      reason: `the interrupted delivery could not finish: ${errorMessage(error)}`,
      files: [],
    };
  }
  if (installed.kind === 'late')
    return {
      kind: 'refused',
      reason: 'the interrupted delivery finds your index changed for its files',
      files: installed.files,
    };
  if (installed.kind === 'busy')
    return {
      kind: 'refused',
      reason: 'the index is locked: another Git process is using the index; retry',
      files: [],
    };
  if (installed.kind !== 'installed')
    return {
      kind: 'refused',
      reason: `the interrupted delivery could not finish: ${installed.reason}`,
      files: journal.files,
    };
  const result = await advanceBranch(
    repository,
    { branch: journal.branch, commit: journal.parent },
    { branch: journal.branch, commit: journal.commit },
    paths,
  );
  if (result.kind === 'published') {
    const advanced = await advanceDelivery(repository, current, 'published');
    return { kind: 'applied', commit: journal.commit, pending: advanced };
  }
  if (result.restored) {
    await forgetDelivery(repository, pending);
    return { kind: 'restart' };
  }
  return { kind: 'refused', reason: result.reason, files: result.files };
}

/** Whether the temporary index of the record holds exactly the entries of the delivery. */
async function checkoutCompleted(
  repository: string,
  journal: DeliveryJournal,
  delivered: (Entry | null)[],
): Promise<boolean> {
  const checkout = journal.checkout;
  if (checkout === undefined) return false;
  const index = await repositoryPath(repository, checkout.index);
  if (!existsSync(index)) return false;
  const entries = await indexEntries(repository, journal.files, { GIT_INDEX_FILE: index });
  return entries.every((entry, position) => sameEntry(entry, delivered[position] ?? null));
}

/**
 * Restarts a delivery whose checkout never moved the index or the files: only a path that provably
 * still holds `parent` may be taken as untouched, and every other path is the user's and is named.
 */
async function keptOrRestart(repository: string, pending: PendingDelivery): Promise<ResumeResult> {
  const { parent, commit, files } = pending.journal;
  const kept = await unprovenPaths(repository, { parent, commit, files });
  if (kept.length > 0)
    return {
      kind: 'refused',
      reason: 'the interrupted delivery has your own content in the files of the run',
      files: kept,
    };
  await forgetDelivery(repository, pending);
  return { kind: 'restart' };
}

/** Whether the branch of the delivery holds its commit: the delivery reached HEAD. */
async function published(repository: string, pending: PendingDelivery): Promise<boolean> {
  const { branch, commit } = pending.journal;
  const result = await runGit(
    repository,
    ['merge-base', '--is-ancestor', commit, branch ?? 'HEAD'],
    {
      allowFailure: true,
    },
  );
  return result.code === 0;
}

/**
 * Which version the index holds for the delivered paths: the commit before the delivery, the
 * delivery itself, or something else of the user. Unrelated staged entries never matter.
 */
async function indexState(
  repository: string,
  paths: DeliveryPaths,
): Promise<{ kind: 'original' | 'delivered' | 'changed'; files: string[] }> {
  const [original, delivered, index] = await Promise.all([
    revisionEntries(repository, paths.parent, paths.files),
    revisionEntries(repository, paths.commit, paths.files),
    indexEntries(repository, paths.files),
  ]);
  const changed: string[] = [];
  let deliveredCount = 0;
  let originalCount = 0;
  for (const [position, file] of paths.files.entries()) {
    const entry = index[position] ?? null;
    if (sameEntry(entry, delivered[position] ?? null)) deliveredCount += 1;
    else if (sameEntry(entry, original[position] ?? null)) originalCount += 1;
    else changed.push(file);
  }
  if (changed.length > 0) return { kind: 'changed', files: changed };
  const total = paths.files.length;
  if (deliveredCount === total) return { kind: 'delivered', files: [] };
  if (originalCount === total) return { kind: 'original', files: [] };
  return { kind: 'changed', files: paths.files };
}
