import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { git, runGitBuffer } from '../runner.ts';
import {
  verificationFileDigest,
  verificationInputBudget,
  verificationInputLimits,
} from './bounded.ts';

/** Compare raw commit blobs, not diff's filter-normalized view or trusted index flags. */
export async function verifySubmittedWorktree(
  tree: string,
  head: string,
  expectedPaths: readonly string[],
): Promise<void> {
  const listing = await runGitBuffer(tree, ['--no-replace-objects', 'ls-tree', '-r', '-z', head], {
    maxBuffer: verificationInputLimits.metadataBytes,
  });
  if (!Buffer.from(listing.toString('utf8')).equals(listing))
    throw new Error('unsupported verification handoff paths');
  const entries = listing.toString('utf8').split('\0').filter(Boolean);
  if (entries.length > verificationInputLimits.entries)
    throw new Error('Verification input limit exceeded');
  const paths = entries.map((entry) => entry.slice(entry.indexOf('\t') + 1)).sort();
  if (JSON.stringify(paths) !== JSON.stringify([...expectedPaths].sort()))
    throw new Error('verification handoff submitted paths differ from checked worktree');
  const budget = verificationInputBudget();
  for (const entry of entries) {
    const tab = entry.indexOf('\t');
    const [mode, type, oid] = entry.slice(0, tab).split(' ');
    if (type !== 'blob' || !['100644', '100755'].includes(mode!))
      throw new Error('unsupported verification handoff entry');
    const path = resolve(tree, entry.slice(tab + 1));
    const stat = await lstat(path);
    if (!stat.isFile() || Boolean(stat.mode & 0o111) !== (mode === '100755'))
      throw new Error('verification handoff submitted file mode differs');
    const size = Number(await git(tree, '--no-replace-objects', 'cat-file', '-s', oid!));
    if (
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > verificationInputLimits.fileBytes ||
      size + budget.bytes > verificationInputLimits.totalBytes
    )
      throw new Error('Verification input limit exceeded');
    const blob = await runGitBuffer(tree, ['--no-replace-objects', 'cat-file', 'blob', oid!], {
      maxBuffer: verificationInputLimits.fileBytes,
    });
    budget.bytes += blob.length;
    const digest = createHash('sha256').update(blob).digest('hex');
    if (digest !== (await verificationFileDigest(path, budget)))
      throw new Error('verification handoff submitted tree bytes differ from checked worktree');
  }
}
