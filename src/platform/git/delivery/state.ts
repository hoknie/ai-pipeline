import { runGit } from '../runner.ts';
import {
  blockedWorkingState,
  indexEntries,
  revisionEntries,
  sameEntry,
  workingState,
  workingValue,
} from './entries.ts';

export interface DeliveryPaths {
  /** The commit the delivery starts from: the state the index and files still hold. */
  parent: string;
  /** The delivery commit: the tree of `parent` with the run files only. */
  commit: string;
  /** The committed paths: the only ones the update touches. */
  files: string[];
}

/**
 * Records fresh stat data of the paths that provably hold their index content, so a file written
 * again with the same bytes is not "not uptodate" for a two-tree checkout. The refresh is asked
 * for the whole index without path operands: with a path operand Git prepares the current content
 * of that path, and a file the user edited after it was checked would land in the index. A file
 * whose working copy differs from the index, is a directory or is unreadable is never refreshed
 * here, and the checkout itself refuses it instead of writing it into the index.
 */
export async function refreshClean(repository: string, files: string[]): Promise<void> {
  if (files.length === 0) return;
  const [index, work] = await Promise.all([
    indexEntries(repository, files),
    Promise.all(files.map((file) => workingState(repository, file))),
  ]);
  const clean = files.filter((file, position) => {
    const state = work[position]!;
    if (blockedWorkingState(state)) return false;
    return sameEntry(workingValue(state), index[position] ?? null);
  });
  if (clean.length === 0) return;
  await runGit(repository, ['update-index', '-q', '--refresh'], {
    allowFailure: true,
  });
}

/**
 * Moves the index and the working files of the delivered paths from `from` to `to` in one
 * two-tree checkout of the user's index: used to put a delivery back, never to publish one. Git
 * takes the index lock itself, refuses to overwrite local edits and writes the index last.
 */
async function moveIndex(
  repository: string,
  from: string,
  to: string,
  paths: string[] = [],
): Promise<{ ok: boolean; stderr: string }> {
  await refreshClean(repository, paths);
  const result = await runGit(repository, ['read-tree', '-m', '-u', from, to], {
    allowFailure: true,
  });
  return { ok: result.code === 0, stderr: result.stderr.trim() };
}

/** Puts the index and the working files back to `parent`: the delivery never becomes visible. */
export async function revertIndex(repository: string, paths: DeliveryPaths): Promise<boolean> {
  return (await moveIndex(repository, paths.commit, paths.parent, paths.files)).ok;
}

/**
 * Files whose index entry or working copy no longer holds `parent`: a change the user made while
 * the delivery prepared. A path that is a directory or unreadable is never the parent state.
 */
export async function changedPaths(
  repository: string,
  parent: string,
  files: string[],
): Promise<string[]> {
  const [original, index, work] = await Promise.all([
    revisionEntries(repository, parent, files),
    indexEntries(repository, files),
    Promise.all(files.map((file) => workingState(repository, file))),
  ]);
  return files.filter((file, position) => {
    const state = work[position]!;
    if (blockedWorkingState(state)) return true;
    return (
      !sameEntry(index[position] ?? null, original[position] ?? null) ||
      !sameEntry(workingValue(state), original[position] ?? null)
    );
  });
}

/**
 * The delivered paths whose index entry or working copy does not provably hold `parent`. A file
 * whose content equals the run files is not proof that the two-tree checkout wrote it: the user may
 * have written the same bytes while the checkout could not run. Such a path is the user's state and
 * is named instead of being rewritten from a commit it may not come from.
 */
export async function unprovenPaths(repository: string, paths: DeliveryPaths): Promise<string[]> {
  const [original, index, work] = await Promise.all([
    revisionEntries(repository, paths.parent, paths.files),
    indexEntries(repository, paths.files),
    Promise.all(paths.files.map((file) => workingState(repository, file))),
  ]);
  return paths.files.filter((file, position) => {
    if (!sameEntry(index[position] ?? null, original[position] ?? null)) return true;
    const state = work[position]!;
    if (blockedWorkingState(state)) return true;
    return !sameEntry(workingValue(state), original[position] ?? null);
  });
}

/**
 * Brings the delivered paths back to `parent` after an interruption: only a path whose index entry
 * and working file both still hold the delivery is rewritten, so a user who reverted a delivered
 * file and staged it keeps that state and gets its path back in `files`. A directory or an
 * unreadable path is the user's state too: it is named, never replaced.
 */
export async function revertDelivery(
  repository: string,
  paths: DeliveryPaths,
): Promise<{ reverted: boolean; files: string[] }> {
  const [original, delivered] = await Promise.all([
    revisionEntries(repository, paths.parent, paths.files),
    revisionEntries(repository, paths.commit, paths.files),
  ]);
  const [index, work] = await Promise.all([
    indexEntries(repository, paths.files),
    Promise.all(paths.files.map((file) => workingState(repository, file))),
  ]);
  const keep = paths.files.filter((file, position) => {
    if (sameEntry(original[position] ?? null, delivered[position] ?? null)) return false;
    const state = work[position]!;
    if (blockedWorkingState(state)) return true;
    return (
      !sameEntry(index[position] ?? null, delivered[position] ?? null) ||
      !sameEntry(workingValue(state), delivered[position] ?? null)
    );
  });
  if (keep.length > 0) return { reverted: false, files: keep };
  const reverted = await revertIndex(repository, paths);
  return { reverted, files: reverted ? [] : paths.files };
}
