import { copyFileSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

import { errorMessage } from '../../errors/index.ts';
import { git, runGit } from '../runner.ts';
import { indexEntries, revisionEntries, sameEntry, type Entry } from './entries.ts';
import { repositoryPath } from './journal.ts';

/** The state of the install of the delivered entries into the user's index. */
export type InstallResult =
  | { kind: 'installed' }
  | { kind: 'late'; files: string[] }
  | { kind: 'busy' }
  | { kind: 'inconsistent'; reason: string };

export interface CheckoutInstall {
  /** Absolute path of the temporary index the two-tree checkout wrote. */
  index: string;
  /** Content of the index lock that proves this delivery owns the install. */
  token: string;
  /** Entries of the delivered paths before the checkout: the only accepted old state. */
  original: (Entry | null)[];
  /** Records the installed checkout in the journal while the index lock is still held. */
  recorded: () => Promise<void>;
}

/**
 * Installs the entries of the temporary index into the user's index as one operation: the index
 * lock is taken first, the delivered paths are checked again under it, and a copy of the current
 * index with those entries lands over the index atomically. Unrelated staged entries are copied
 * with it, so the delivery neither drops nor re-stages the work of the user.
 *
 * The check and the write share the lock, so a path whose entry changed since the checkout was
 * staged by the user in that window: it is named and kept, together with its working copy, instead
 * of being taken for the work of the delivery or restored from the commit before it. The phase
 * record of the installed checkout is written under the same lock, so a stop leaves either an
 * untouched index or a journal that proves the install of this delivery. One state escapes that
 * rule: a stop between the write and its record leaves this delivery's own index lock behind, and
 * that lock proves no Git process wrote the index after the stop. When the lock is adopted and
 * every changed entry holds the delivery, the entries are the install's work and the record is
 * written to finish the delivery; without the lock the same entries stay unproven and are refused.
 */
export async function installCheckout(
  repository: string,
  paths: { commit: string; files: string[] },
  install: CheckoutInstall,
): Promise<InstallResult> {
  const lock = await holdIndex(repository, install.token);
  if (lock.kind === 'busy') return { kind: 'busy' };
  try {
    const [delivered, current, entries] = await Promise.all([
      revisionEntries(repository, paths.commit, paths.files),
      indexEntries(repository, paths.files),
      indexEntries(repository, paths.files, { GIT_INDEX_FILE: install.index }),
    ]);
    // The temporary index must hold exactly the delivery: it is the proof that this checkout ran,
    // and the only source of the entries that reach the user's index.
    if (!entries.every((entry, position) => sameEntry(entry, delivered[position] ?? null)))
      return { kind: 'inconsistent', reason: 'the checkout of the delivery is unproven' };
    const late = paths.files
      .map((file, position) => ({
        file,
        changed: !sameEntry(current[position] ?? null, install.original[position] ?? null),
      }))
      .filter(({ changed }) => changed)
      .map(({ file }) => file);
    if (late.length > 0) {
      const adopted =
        lock.adopted &&
        paths.files.every((file, position) =>
          late.includes(file)
            ? sameEntry(current[position] ?? null, delivered[position] ?? null)
            : true,
        );
      // An entry equal to the delivery is only the install's work when the delivery's own lock
      // survived the stop; otherwise it may be a staging of the user and is named and kept.
      if (!adopted) return { kind: 'late', files: late };
    }
    if (!(await writeEntries(repository, paths.files, `${install.index}.install`, entries)))
      return { kind: 'inconsistent', reason: 'the index did not take the delivered entries' };
    try {
      await install.recorded();
    } catch (error) {
      // Without the record a repeat could not tell the install from the user's own staging, so
      // the entries go back before the lock is released. The working files keep the checkout and
      // the temporary index stays: a retry of the delivery finishes it instead of starting over.
      await writeEntries(repository, paths.files, `${install.index}.undo`, install.original);
      throw error;
    }
    return { kind: 'installed' };
  } finally {
    rmSync(await repositoryPath(repository, 'index.lock'), { force: true });
  }
}

/**
 * Takes the index lock with `token`. A lock that holds the same token is the one a stopped run of
 * this delivery left behind: it is removed, the lock is taken again and the hold is reported as
 * `adopted`, the proof that no Git process wrote the index since that stop. Any other lock
 * belongs to a live owner and is respected.
 */
async function holdIndex(
  repository: string,
  token: string,
): Promise<{ kind: 'held'; adopted: boolean } | { kind: 'busy' }> {
  const lock = await repositoryPath(repository, 'index.lock');
  let adopted = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(lock, token, { flag: 'wx' });
      return { kind: 'held', adopted };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let contents: string | null = null;
      try {
        contents = readFileSync(lock, 'utf8');
      } catch {
        return { kind: 'busy' };
      }
      if (contents !== token) return { kind: 'busy' };
      rmSync(lock, { force: true });
      adopted = true;
    }
  }
  return { kind: 'busy' };
}

/**
 * Applies `entries` for `files` to a copy of the index and lands that copy as the index. The
 * entries are read back from the copy before it lands: an index that did not take them never
 * replaces the user's one.
 */
async function writeEntries(
  repository: string,
  files: string[],
  staging: string,
  entries: (Entry | null)[],
): Promise<boolean> {
  copyFileSync(await repositoryPath(repository, 'index'), staging);
  const zeros = await zeroObjectId(repository);
  const input = files
    .map((file, position) => {
      const entry = entries[position] ?? null;
      return entry === null ? `0 ${zeros}\t${file}\0` : `${entry.mode} ${entry.oid}\t${file}\0`;
    })
    .join('');
  await runGit(repository, ['update-index', '-z', '--index-info'], {
    env: { GIT_INDEX_FILE: staging },
    input,
  });
  const written = await indexEntries(repository, files, { GIT_INDEX_FILE: staging });
  if (!written.every((entry, position) => sameEntry(entry, entries[position] ?? null))) {
    rmSync(staging, { force: true });
    return false;
  }
  renameSync(staging, await repositoryPath(repository, 'index'));
  return true;
}

/** The all-zero object id of the repository, as `update-index --index-info` removes an entry. */
async function zeroObjectId(repository: string): Promise<string> {
  return (await git(repository, 'rev-parse', '--show-object-format')) === 'sha256'
    ? '0'.repeat(64)
    : '0'.repeat(40);
}
