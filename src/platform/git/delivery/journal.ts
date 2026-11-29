import { existsSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { git, gitFailure } from '../runner.ts';

/**
 * Steps of a commit delivery that survive a stop: the two-tree checkout of the run files, the
 * update of HEAD, then the include paths.
 */
export type DeliveryPhase = 'prepared' | 'update' | 'published';

/**
 * The temporary index and the index lock a delivery owns. Git writes the two-tree checkout into
 * `index` instead of the user's index: the finished file proves that this exact delivery ran its
 * checkout even when the process stops before it records the phase, and it gives recovery the
 * entries to install without trusting content that only equals the run.
 */
export interface DeliveryCheckout {
  /** Name of the temporary index as `git rev-parse --git-path` reaches it. */
  index: string;
  /** Content of the index lock the delivery takes to install the entries. */
  token: string;
}

/**
 * The state of a commit delivery written before it changes anything: a retry finishes that exact
 * delivery from it instead of committing a second time. The phases tell recovery what may already
 * have happened: `prepared` means the record exists and the two-tree checkout may have written its
 * temporary index, while the user's index is untouched; `update` means the checkout was installed
 * and the branch, moved after it, may not hold the commit yet; `published` means HEAD, the index
 * and the files hold the delivery and only the include paths and this record are left.
 */
export interface DeliveryJournal {
  /** Identity of the delivery request: a journal never finishes a delivery of another request. */
  key: string;
  /** The branch HEAD pointed at when the delivery prepared; null for a detached HEAD. */
  branch: string | null;
  /** The delivery commit; HEAD holds it once the branch moved. */
  commit: string;
  /** The commit the delivery started from. */
  parent: string;
  /** Files the delivery committed: the only paths a recovery may touch. */
  files: string[];
  phase: DeliveryPhase;
  /** The temporary index of the two-tree checkout, recorded before it runs. */
  checkout?: DeliveryCheckout;
  /** The process that owns the delivery; a live owner means it is still running. */
  owner?: number;
}

export interface PendingDelivery {
  journal: DeliveryJournal;
  /** The exact journal file contents, so a cleanup never removes a newer journal. */
  contents: string;
}

const HASH = /^[a-f0-9]{40,64}$/;

/** Deliveries of this process that are running right now, by key: a pid alone never expires. */
const running = new Set<string>();

function isCheckout(value: unknown): value is DeliveryCheckout {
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

function isJournal(value: unknown): value is DeliveryJournal {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.key === 'string' &&
    entry.key !== '' &&
    typeof entry.commit === 'string' &&
    HASH.test(entry.commit) &&
    typeof entry.parent === 'string' &&
    HASH.test(entry.parent) &&
    (entry.branch === null || typeof entry.branch === 'string') &&
    (entry.phase === 'prepared' || entry.phase === 'update' || entry.phase === 'published') &&
    Array.isArray(entry.files) &&
    entry.files.every((file) => typeof file === 'string' && file !== '') &&
    (entry.checkout === undefined || isCheckout(entry.checkout)) &&
    (entry.owner === undefined ||
      (Number.isSafeInteger(entry.owner) && (entry.owner as number) > 0))
  );
}

/** A path inside the Git directory of `repository`, as Git itself names it. */
export async function repositoryPath(repository: string, name: string): Promise<string> {
  return resolve(repository, await git(repository, 'rev-parse', '--git-path', name));
}

/**
 * Removes the index lock a stopped run of this delivery left behind: a lock whose content is
 * exactly `token` was written by this delivery, and while it existed no Git process could write
 * the index, so the lock is the artifact of that stop and is removed. A lock with any other
 * content belongs to a live owner and stays; whether a lock was removed is reported.
 */
export async function removeOwnIndexLock(repository: string, token: string): Promise<boolean> {
  const lock = await repositoryPath(repository, 'index.lock');
  let contents: string;
  try {
    contents = readFileSync(lock, 'utf8');
  } catch {
    return true; // No lock at all: nothing of this delivery blocks the index.
  }
  if (contents !== token) return false;
  rmSync(lock, { force: true });
  return true;
}

async function journalPath(repository: string): Promise<string> {
  return repositoryPath(repository, 'aip-commit-delivery.json');
}

/** Records the transaction; the process that writes it owns the delivery it describes. */
export async function recordDelivery(
  repository: string,
  journal: Omit<DeliveryJournal, 'owner'> & { owner?: number },
): Promise<PendingDelivery> {
  const contents = JSON.stringify({ ...journal, owner: journal.owner ?? process.pid });
  const path = await journalPath(repository);
  try {
    writeFileSync(path, contents, { flag: 'wx', flush: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    // Another delivery recorded its journal between the read and this write: it is not ours.
    throw gitFailure('another delivery started in this repository; retry');
  }
  return { journal: JSON.parse(contents) as DeliveryJournal, contents };
}

/**
 * Rewrites the journal of a running delivery with a new phase. The record is replaced atomically,
 * so a stop leaves either the old or the new phase, never a truncated file.
 */
export async function advanceDelivery(
  repository: string,
  pending: PendingDelivery,
  phase: DeliveryPhase,
): Promise<PendingDelivery> {
  if (pending.journal.phase === phase) return pending;
  const contents = JSON.stringify({ ...pending.journal, phase });
  const path = await journalPath(repository);
  if (!existsSync(path) || readFileSync(path, 'utf8') !== pending.contents)
    throw gitFailure('the delivery journal changed during delivery; retry');
  writeFileSync(`${path}.new`, contents, { flush: true });
  renameSync(`${path}.new`, path);
  return { journal: JSON.parse(contents) as DeliveryJournal, contents };
}

/** The journal of a delivery that did not finish, or null. A broken journal is never guessed away. */
export async function readDelivery(repository: string): Promise<PendingDelivery | null> {
  const path = await journalPath(repository);
  if (!existsSync(path)) return null;
  const contents = readFileSync(path, 'utf8');
  let data: unknown;
  try {
    data = JSON.parse(contents);
  } catch {
    throw gitFailure('invalid interrupted delivery journal; manual recovery required');
  }
  if (!isJournal(data))
    throw gitFailure('invalid interrupted delivery journal; manual recovery required');
  return { journal: data, contents };
}

/**
 * Takes ownership of a delivery in this process. A second call for the same delivery fails, while
 * the record it wrote stays in place: the release of the call, not the pid, ends the ownership, so
 * a delivery that failed with an I/O error can be retried by the same daemon.
 */
export function enterDelivery(key: string): () => void {
  if (running.has(key)) throw gitFailure('a delivery of this repository is in progress; retry');
  running.add(key);
  return () => running.delete(key);
}

/**
 * Whether another process that wrote the journal is still running: such a delivery is not pending.
 * Deliveries of this process are owned by the call that runs them, not by the process id, so a
 * delivery that failed with an I/O error can be retried by the same daemon.
 */
export function deliveryRunning(journal: DeliveryJournal): boolean {
  if (journal.owner === undefined || journal.owner === process.pid) return false;
  try {
    process.kill(journal.owner, 0);
    return true;
  } catch (error) {
    // EPERM or an unknown failure is not evidence that the owner has exited.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/**
 * Removes the journal and the temporary index it names; a late cleanup must not unlink a newer
 * delivery's journal or its own checkout file. The delivery's own index lock goes with them: a
 * lock whose content is the token of this delivery is the artifact of a stop between the install
 * and its release, and a lock of anyone else stays.
 */
export async function forgetDelivery(repository: string, pending: PendingDelivery): Promise<void> {
  const path = await journalPath(repository);
  if (existsSync(path) && readFileSync(path, 'utf8') === pending.contents) unlinkSync(path);
  const checkout = pending.journal.checkout;
  if (checkout === undefined) return;
  const index = await repositoryPath(repository, checkout.index);
  for (const stale of [index, `${index}.lock`, `${index}.install`, `${index}.install.lock`])
    rmSync(stale, { force: true });
  await removeOwnIndexLock(repository, checkout.token);
}

/** A delivery whose include paths and record were finished: a retry of it writes nothing. */
export interface CompletedDelivery {
  key: string;
  commit: string;
}

/**
 * The finished deliveries of this repository. A record is checked against HEAD when it is used
 * and is never trimmed by the number of later deliveries: a repeat of a finished run never
 * rewrites its include paths or adds a commit while its commit is still in HEAD.
 */
interface Ledger {
  deliveries: CompletedDelivery[];
}

function isLedger(value: unknown): value is Ledger {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return (
    Array.isArray(entry.deliveries) &&
    entry.deliveries.every(
      (item) =>
        !!item &&
        typeof item === 'object' &&
        typeof (item as Record<string, unknown>).key === 'string' &&
        (item as Record<string, unknown>).key !== '' &&
        typeof (item as Record<string, unknown>).commit === 'string' &&
        HASH.test((item as Record<string, unknown>).commit as string),
    )
  );
}

async function ledgerPath(repository: string): Promise<string> {
  return resolve(
    repository,
    await git(repository, 'rev-parse', '--git-path', 'aip-commit-delivery-done.json'),
  );
}

/** The finished delivery of this exact request, or null. A broken record is never guessed away. */
export async function completedDelivery(
  repository: string,
  key: string,
): Promise<CompletedDelivery | null> {
  const path = await ledgerPath(repository);
  if (!existsSync(path)) return null;
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw gitFailure('invalid completed delivery record; manual recovery required');
  }
  if (!isLedger(data))
    throw gitFailure('invalid completed delivery record; manual recovery required');
  return data.deliveries.find((delivery) => delivery.key === key) ?? null;
}

/**
 * Remembers that this request is delivered and its include paths are written: a repeat of it must
 * not write them again, even when the user brings an include path back to the state before the run.
 */
export async function recordCompleted(
  repository: string,
  completed: CompletedDelivery,
): Promise<void> {
  const path = await ledgerPath(repository);
  let ledger: Ledger = { deliveries: [] };
  if (existsSync(path)) {
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      throw gitFailure('invalid completed delivery record; manual recovery required');
    }
    if (!isLedger(data))
      throw gitFailure('invalid completed delivery record; manual recovery required');
    ledger = data;
  }
  const deliveries = [
    ...ledger.deliveries.filter((delivery) => delivery.key !== completed.key),
    completed,
  ];
  writeFileSync(`${path}.new`, JSON.stringify({ deliveries }), { flush: true });
  renameSync(`${path}.new`, path);
}
