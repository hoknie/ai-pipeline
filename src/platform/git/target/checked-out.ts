import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';

import { dirtyPaths, type DeliveryOutcome } from '../delivery.ts';
import { git, runGit } from '../runner.ts';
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

/** Keep refs locked until Git has safely updated the index and working files. */
export async function advanceCheckedOut(
  repository: string,
  ref: string,
  marker: string,
  tip: string,
  commit: string,
): Promise<DeliveryOutcome | null> {
  const staged = await runGit(repository, ['diff', '--cached', '--quiet', tip], {
    allowFailure: true,
  });
  if (staged.code !== 0)
    return refusal('the index has staged changes; commit or unstage them first');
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
  try {
    child.stdin.write(`start\nupdate ${ref} ${commit} ${tip}\ncreate ${marker} ${commit}\nprepare\n`);
    if ((await lines.next()).value !== 'start: ok' || (await lines.next()).value !== 'prepare: ok')
      return refusal(`target branch changed during delivery; retry: ${error.trim()}`);
    if ((await git(repository, 'symbolic-ref', '-q', 'HEAD')) !== ref)
      return refusal('the checked-out branch changed during delivery; retry');
    // A restored file can have new stat data but identical contents; refresh before checkout.
    await runGit(repository, ['update-index', '--refresh'], { allowFailure: true });
    const changed = (await git(repository, 'diff', '--name-only', '-z', tip, commit)).split('\0').filter(Boolean);
    const dirty = await dirtyPaths(repository);
    const files = changed.filter((path) => dirty.some((edit) => edit === path || edit.startsWith(`${path}/`) || path.startsWith(`${edit}/`)));
    if (files.length)
      return { kind: 'refused', reason: 'the changes conflict with your working tree', files, conflict: true };
    // Keep the Git owner alive through journal cleanup, including after commit
    // releases the ref locks. EOF in finally also handles daemon interruption.
    const clearJournal = await recordCheckout(repository, { ref, marker, tip, commit, owner: child.pid });
    // Two-tree checkout refuses overwritten local edits and untracked files, before writing.
    const checkout = await runGit(repository, ['read-tree', '-m', '-u', tip, commit], {
      allowFailure: true,
    });
    if (checkout.code !== 0) {
      await clearJournal();
      // A failed checkout alone proves no overlap (index locks, permissions and
      // unavailable objects fail here too). Only the explicit path check above
      // produces a confirmed conflict signal.
      return refusal(`target checkout failed; retry: ${checkout.stderr.trim()}`);
    }
    child.stdin.write('commit\n');
    if ((await lines.next()).value !== 'commit: ok') {
      await runGit(repository, ['read-tree', '-m', '-u', commit, tip]);
      await clearJournal();
      return refusal(`target transaction failed; working tree restored: ${error.trim()}`);
    }
    await clearJournal();
    return null;
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    await exited;
  }
}

function refusal(reason: string): Extract<DeliveryOutcome, { kind: 'refused' }> {
  return { kind: 'refused', reason, files: [] };
}
