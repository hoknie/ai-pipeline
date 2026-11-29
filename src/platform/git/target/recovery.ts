import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { git, runGit } from '../runner.ts';

interface Journal {
  ref: string;
  marker: string;
  tip: string;
  commit: string;
  owner?: number;
}

function isJournal(value: unknown): value is Journal {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.ref === 'string' && /^refs\/heads\/[^\s]+$/.test(entry.ref) &&
    typeof entry.marker === 'string' && /^refs\/aip\/[^/\s]+\/deliveries\/[a-f0-9]+$/.test(entry.marker) &&
    typeof entry.tip === 'string' && /^[a-f0-9]{40,64}$/.test(entry.tip) &&
    typeof entry.commit === 'string' && /^[a-f0-9]{40,64}$/.test(entry.commit) &&
    (entry.owner === undefined || (Number.isSafeInteger(entry.owner) && (entry.owner as number) > 0))
  );
}

async function journalPath(repository: string): Promise<string> {
  return resolve(repository, await git(repository, 'rev-parse', '--git-path', 'aip-target-delivery.json'));
}

function removeJournal(path: string, contents: string): void {
  // No await between comparing and removing: a late cleanup must not unlink
  // a newer delivery's journal (or fail if another recovery already removed it).
  if (existsSync(path) && readFileSync(path, 'utf8') === contents) unlinkSync(path);
}

/** Written before checkout, so a restarted daemon can finish the exact same CAS transaction. */
export async function recordCheckout(repository: string, journal: Journal): Promise<() => Promise<void>> {
  const path = await journalPath(repository);
  const contents = JSON.stringify(journal);
  writeFileSync(path, contents, { flag: 'wx', flush: true });
  return async () => {
    removeJournal(path, contents);
  };
}

export async function recoverCheckout(repository: string, expectedRef: string, expectedMarker: string, completedOnly = false): Promise<string | null> {
  const path = await journalPath(repository);
  if (!existsSync(path)) return null;
  let data: unknown;
  let contents: string;
  try {
    contents = readFileSync(path, 'utf8');
    data = JSON.parse(contents);
  } catch {
    return 'invalid interrupted target delivery journal; manual recovery required';
  }
  if (!isJournal(data)) return 'invalid interrupted target delivery journal; manual recovery required';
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
    removeJournal(path, contents);
    return null;
  }
  if (completedOnly) return 'completed target delivery journal changed; retry';
  if (ref !== expectedRef || marker !== expectedMarker)
    return `interrupted target delivery ${marker} to ${ref}; retry that exact delivery before applying another`;
  const head = await runGit(repository, ['symbolic-ref', '-q', 'HEAD'], { allowFailure: true });
  const current = await runGit(repository, ['rev-parse', '--verify', ref], { allowFailure: true });
  if (head.code !== 0 || head.stdout.trim() !== ref || current.code !== 0 || current.stdout.trim() !== tip)
    return 'interrupted target delivery: target branch changed; restore its original checkout before retry';
  const index = await runGit(repository, ['write-tree'], { allowFailure: true });
  if (index.code !== 0) return 'interrupted target delivery: index has conflicts; resolve them before retry';
  const tree = index.stdout.trim();
  if (tree === (await git(repository, 'rev-parse', `${tip}^{tree}`))) {
    // Checkout never completed. No user index entries or files need changing.
    removeJournal(path, contents);
    return null;
  }
  if (tree !== (await git(repository, 'rev-parse', `${commit}^{tree}`)))
    return 'interrupted target delivery: index changed since checkout; preserve your staged changes before retry';
  const updated = await runGit(repository, ['update-ref', '--stdin'], {
    allowFailure: true,
    input: `start\nupdate ${ref} ${commit} ${tip}\ncreate ${marker} ${commit}\nprepare\ncommit\n`,
  });
  if (updated.code !== 0) return 'interrupted target delivery: target transaction unavailable; retry';
  // Files and index already contain this commit. Do not touch subsequent user edits.
  removeJournal(path, contents);
  return null;
}
