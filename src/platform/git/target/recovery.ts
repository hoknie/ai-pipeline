import { existsSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { git, gitFailure, runGit } from '../runner.ts';
import { LITERAL_PATHSPECS } from '../user-state.ts';
import { errorMessage } from '../../errors/index.ts';
import { indexEntries, revisionEntries, sameEntry, workingState } from '../delivery/entries.ts';
import { installCheckout } from '../delivery/install.ts';
import { removeOwnIndexLock, repositoryPath } from '../delivery/journal.ts';
import { classifyCheckout } from '../delivery/recovery.ts';

/** The temporary index and the index lock that prove this delivery ran its checkout. */
interface CheckoutProof {
  /** Name of the temporary index as `git rev-parse --git-path` reaches it. */
  index: string;
  /** Content of the index lock the install of the entries takes. */
  token: string;
}

interface Journal {
  ref: string;
  marker: string;
  tip: string;
  commit: string;
  owner?: number;
  /**
   * `prepared` until the entries of the delivery reached the index, `installed` after. Records of
   * the older flow, which wrote the user's index directly, omit it.
   */
  phase?: 'prepared' | 'installed';
  /** The temporary index of the two-tree checkout, recorded before it runs. */
  checkout?: CheckoutProof;
}

function isProof(value: unknown): value is CheckoutProof {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.index === 'string' &&
    entry.index !== '' &&
    !entry.index.startsWith('/') &&
    !entry.index.split('/').includes('..') &&
    typeof entry.token === 'string' &&
    entry.token !== ''
  );
}

function isJournal(value: unknown): value is Journal {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.ref === 'string' && /^refs\/heads\/[^\s]+$/.test(entry.ref) &&
    typeof entry.marker === 'string' && /^refs\/aip\/[^/\s]+\/deliveries\/[a-f0-9]+$/.test(entry.marker) &&
    typeof entry.tip === 'string' && /^[a-f0-9]{40,64}$/.test(entry.tip) &&
    typeof entry.commit === 'string' && /^[a-f0-9]{40,64}$/.test(entry.commit) &&
    (entry.owner === undefined || (Number.isSafeInteger(entry.owner) && (entry.owner as number) > 0)) &&
    (entry.phase === undefined || entry.phase === 'prepared' || entry.phase === 'installed') &&
    (entry.checkout === undefined || isProof(entry.checkout))
  );
}

function readJournal(path: string): Journal | null {
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return isJournal(data) ? data : null;
  } catch {
    return null;
  }
}

async function journalPath(repository: string): Promise<string> {
  return resolve(repository, await git(repository, 'rev-parse', '--git-path', 'aip-target-delivery.json'));
}

/** Retires the journal of this exact delivery and its checkout files; a newer journal stays. */
async function removeJournal(repository: string, path: string, journal: Journal): Promise<void> {
  if (existsSync(path)) {
    const onDisk = readJournal(path);
    if (onDisk !== null && onDisk.marker === journal.marker && onDisk.ref === journal.ref) unlinkSync(path);
  }
  if (journal.checkout === undefined) return;
  const index = await repositoryPath(repository, journal.checkout.index);
  for (const stale of [index, `${index}.lock`, `${index}.install`, `${index}.install.lock`]) rmSync(stale, { force: true });
  // The delivery's own index lock goes with the journal: a stop between the install of the
  // entries and the release of the lock leaves it behind, and it would block every index command
  // of the user and every later delivery. A lock with any other content belongs to a live owner
  // and stays.
  await removeOwnIndexLock(repository, journal.checkout.token);
}

/** Moves the journal to the `installed` phase; called under the index lock of the install. */
async function advanceToInstalled(repository: string, journal: Journal): Promise<void> {
  const path = await journalPath(repository);
  const current = existsSync(path) ? readJournal(path) : null;
  if (current === null || current.marker !== journal.marker || current.phase !== 'prepared')
    throw gitFailure('the target delivery journal changed during delivery');
  writeFileSync(`${path}.new`, JSON.stringify({ ...current, phase: 'installed' }), { flush: true });
  renameSync(`${path}.new`, path);
}

/** The handle a running delivery keeps over its journal. */
export interface CheckoutRecord {
  /** Removes the journal and the checkout files; a journal of another delivery stays. */
  clear(): Promise<void>;
  /** Moves the journal to the `installed` phase, while the index lock is still held. */
  recordInstalled(): Promise<void>;
}

/** Written before checkout, so a restarted daemon can finish the exact same CAS transaction. */
export async function recordCheckout(repository: string, journal: Journal): Promise<CheckoutRecord> {
  const path = await journalPath(repository);
  writeFileSync(path, JSON.stringify(journal), { flag: 'wx', flush: true });
  return {
    clear: () => removeJournal(repository, path, journal),
    recordInstalled: () => advanceToInstalled(repository, journal),
  };
}

export async function recoverCheckout(repository: string, expectedRef: string, expectedMarker: string, completedOnly = false): Promise<string | null> {
  const path = await journalPath(repository);
  if (!existsSync(path)) return null;
  const data = readJournal(path);
  if (data === null) return 'invalid interrupted target delivery journal; manual recovery required';
  const { ref, marker, tip, commit } = data;
  // An idempotent read only retires its own completed journal. It must never
  // recover a different request or touch any checkout, even in another worktree.
  if (completedOnly && (ref !== expectedRef || marker !== expectedMarker)) return null;
  if (data.owner !== undefined) {
    try {
      process.kill(data.owner, 0);
      return `target delivery is still in progress (owner ${data.owner}); wait and retry`;
    } catch (error) {
      // EPERM or an unknown failure is not evidence that the owner has exited.
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
        return `cannot confirm interrupted target delivery owner ${data.owner} has exited; retry later`;
    }
  }
  const recorded = await runGit(repository, ['rev-parse', '--verify', marker], { allowFailure: true });
  if (recorded.code === 0 && recorded.stdout.trim() === commit) {
    const contained = await runGit(repository, ['merge-base', '--is-ancestor', commit, ref], { allowFailure: true });
    if (contained.code !== 0) return 'target branch no longer contains the recorded delivery';
    await removeJournal(repository, path, data);
    return null;
  }
  if (completedOnly) return 'completed target delivery journal changed; retry';
  if (ref !== expectedRef || marker !== expectedMarker)
    return `interrupted target delivery ${marker} to ${ref}; retry that exact delivery before applying another`;
  const head = await runGit(repository, ['symbolic-ref', '-q', 'HEAD'], { allowFailure: true });
  const current = await runGit(repository, ['rev-parse', '--verify', ref], { allowFailure: true });
  if (head.code !== 0 || head.stdout.trim() !== ref || current.code !== 0 || current.stdout.trim() !== tip)
    return 'interrupted target delivery: target branch changed; restore its original checkout before retry';
  // A stop between the `installed` record and the release of the lock leaves this delivery's own
  // index lock behind. The token proves the lock is this delivery's and that no Git process wrote
  // the index since that stop, so it is removed; a lock of anyone else is respected. A `prepared`
  // journal keeps its lock: adopting it under the install below is the proof of `installCheckout`.
  if (
    data.phase === 'installed' &&
    data.checkout !== undefined &&
    !(await removeOwnIndexLock(repository, data.checkout.token))
  )
    return 'interrupted target delivery: the index is locked; retry';
  const index = await runGit(repository, ['write-tree'], { allowFailure: true });
  if (index.code !== 0) return 'interrupted target delivery: index has conflicts; resolve them before retry';
  const changed = (await runGit(repository, ['diff', '--name-only', '-z', '--no-renames', tip, commit], { env: LITERAL_PATHSPECS })).stdout.split('\0').filter(Boolean);
  if (data.phase === 'installed') return await installedRecovery(repository, path, data, changed);
  // The temporary index proves whether the checkout of this delivery ran: only it writes that file.
  if (await checkoutProven(repository, data, changed)) return await preparedRecovery(repository, path, data, changed);
  return await unprovenRecovery(repository, path, data, changed);
}

/** Whether the temporary index of the record holds exactly the entries of the delivery. */
async function checkoutProven(repository: string, journal: Journal, changed: string[]): Promise<boolean> {
  const proof = journal.checkout;
  if (proof === undefined || changed.length === 0) return false;
  const temp = await repositoryPath(repository, proof.index);
  if (!existsSync(temp)) return false;
  const [delivered, entries] = await Promise.all([
    revisionEntries(repository, journal.commit, changed),
    indexEntries(repository, changed, { GIT_INDEX_FILE: temp }),
  ]);
  return entries.every((entry, position) => sameEntry(entry, delivered[position] ?? null));
}

/**
 * Finishes a proven checkout: the working files hold the delivery, the entries may or may not.
 * `installCheckout` re-checks the user's index under its lock, so a staging made in the window is
 * named and kept, and an entries-equal-to-the-delivery state is only finished when the delivery's
 * own index lock survived the stop and proves the install of this delivery.
 */
async function preparedRecovery(repository: string, path: string, journal: Journal, changed: string[]): Promise<string | null> {
  const proof = journal.checkout!;
  const [original, delivered] = await Promise.all([
    revisionEntries(repository, journal.tip, changed),
    revisionEntries(repository, journal.commit, changed),
  ]);
  const work = await Promise.all(changed.map((file) => workingState(repository, file)));
  const state = classifyCheckout(changed, work, original, delivered);
  if (state.kept.length > 0 || (state.putBack.length > 0 && state.written > 0))
    return `interrupted target delivery has your own content in the files of the run: ${(state.kept.length > 0 ? state.kept : state.putBack).join(', ')}`;
  if (state.changed > 0 && state.written === 0) {
    // The user put every delivered file back: nothing of the checkout is left to finish.
    await removeJournal(repository, path, journal);
    return null;
  }
  let installed;
  try {
    installed = await installCheckout(repository, { commit: journal.commit, files: changed }, {
      index: await repositoryPath(repository, proof.index),
      token: proof.token,
      original,
      recorded: () => advanceToInstalled(repository, journal),
    });
  } catch (error) {
    return `interrupted target delivery could not finish: ${errorMessage(error)}; retry`;
  }
  if (installed.kind === 'late')
    return `interrupted target delivery finds your index changed for its files: ${installed.files.join(', ')}`;
  if (installed.kind === 'busy') return 'interrupted target delivery: the index is locked; retry';
  if (installed.kind !== 'installed')
    return `interrupted target delivery could not finish: ${installed.reason}`;
  return await finishAndClean(repository, path, journal);
}

/** The entries of the delivery are provably in the index: only the branch move is left. */
async function installedRecovery(repository: string, path: string, journal: Journal, changed: string[]): Promise<string | null> {
  const state = await deliveredIndex(repository, journal.tip, journal.commit, changed);
  if (state.state === 'changed')
    return 'interrupted target delivery: index changed since checkout; preserve your staged changes before retry';
  if (state.state === 'original') {
    // The user brought the delivered entries back after the install: the delivery restarts.
    await removeJournal(repository, path, journal);
    return null;
  }
  return await finishAndClean(repository, path, journal);
}

/** No proof of a checkout: the index state alone says what may have happened. */
async function unprovenRecovery(repository: string, path: string, journal: Journal, changed: string[]): Promise<string | null> {
  const state = await deliveredIndex(repository, journal.tip, journal.commit, changed);
  if (state.state === 'changed')
    return `interrupted target delivery: index changed since checkout; preserve your staged changes before retry (${state.files.join(', ')})`;
  if (state.state === 'original') {
    // Checkout never touched the delivered paths; unrelated staged entries stay as they are.
    await removeJournal(repository, path, journal);
    return null;
  }
  // A record of the older flow wrote the index itself, so entries equal to the delivery are its
  // work. Without that proof the same entries can only be a staging of the user: they are named.
  if (journal.checkout === undefined || state.files.length === 0)
    return await finishAndClean(repository, path, journal);
  return `interrupted target delivery: your own staged content holds the files of the run: ${state.files.join(', ')}; resolve it before retry`;
}

/** Moves the branch with the transaction and retires the journal of the finished delivery. */
async function finishAndClean(repository: string, path: string, journal: Journal): Promise<string | null> {
  const updated = await runGit(repository, ['update-ref', '--stdin'], {
    allowFailure: true,
    input: `start\nupdate ${journal.ref} ${journal.commit} ${journal.tip}\ncreate ${journal.marker} ${journal.commit}\nprepare\ncommit\n`,
  });
  if (updated.code !== 0) return 'interrupted target delivery: target transaction unavailable; retry';
  await removeJournal(repository, path, journal);
  return null;
}

/**
 * Which version of the delivered paths the index holds: the original tip, the delivery commit, or
 * something else (a later user edit that must not be overwritten). Unrelated staged entries do not
 * matter, so a user's own staged work survives interruption and recovery. The changed paths are
 * named for the refusals.
 */
async function deliveredIndex(
  repository: string,
  tip: string,
  commit: string,
  changed: string[],
): Promise<{ state: 'original' | 'delivered' | 'changed'; files: string[] }> {
  if (changed.length === 0) return { state: 'delivered', files: [] };
  const differs = async (tree: string): Promise<number> => {
    const output = (
      await runGit(
        repository,
        ['diff', '--cached', '--name-only', '-z', '--no-renames', tree, '--', ...changed],
        { env: LITERAL_PATHSPECS },
      )
    ).stdout;
    return output.split('\0').filter(Boolean).length;
  };
  if ((await differs(commit)) === 0) return { state: 'delivered', files: changed };
  if ((await differs(tip)) === 0) return { state: 'original', files: [] };
  return { state: 'changed', files: changed };
}
