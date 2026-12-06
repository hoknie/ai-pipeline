import { createHash } from 'node:crypto';
import { runGitBuffer } from '../../../../../platform/git/runner.ts';
import { existingPaths } from '../../../../../platform/git/workspace.ts';
import { readGitVerificationInputs } from '../../../../../platform/git/verification/inputs.ts';
import type { ContinuationFacts } from '../../../../agents/types/index.ts';

/** Read-only observation includes index, working files, untracked files and explicit absence.
 * The digest is NOT a receipt fingerprint and cannot make a check fresh. */
export async function readContinuationTree(
  worktree: string,
  base: string,
  include: string[] = [],
): Promise<ContinuationFacts['tree']> {
  const result: ContinuationFacts['tree'] = {
    base,
    digest: null,
    changedPaths: [],
    complete: false,
    reasons: [],
  };
  try {
    // Disable rename folding: both the removed and added names are observations.
    // Git enumerates paths without walking ignored output trees or reading file bytes.
    const extra = existingPaths(worktree, include);
    const commands = [
      ['diff', '--no-renames', '--name-only', '-z', base, '--'],
      ['diff', '--cached', '--no-renames', '--name-only', '-z', base, '--'],
      ['ls-files', '--others', '--exclude-standard', '-z'],
    ];
    // commitAll force-adds these existing paths, including ignored directory contents.
    if (extra.length)
      commands.push([
        'ls-files',
        '--others',
        '--ignored',
        '--exclude-standard',
        '-z',
        '--',
        ...extra,
      ]);
    const paths = await Promise.all(
      commands.map((argv) => runGitBuffer(worktree, argv, { maxBuffer: 1024 * 1024 })),
    );
    if (paths.some((b) => !Buffer.from(b.toString('utf8')).equals(b)))
      result.reasons.push('unsupported-path');
    result.changedPaths = [
      ...new Set(
        paths
          .map((bytes) => bytes.toString())
          .join('')
          .split('\0')
          .filter(Boolean),
      ),
    ].sort();
  } catch {
    result.reasons.push('paths-unreadable');
  }
  try {
    const before = await readGitVerificationInputs(worktree, []);
    const after = await readGitVerificationInputs(worktree, []);
    // This observation authenticates names as well as bytes: git ignore metadata
    // outside the worktree can change the path set without changing tree facts.
    const digest = (facts: unknown[]) =>
      createHash('sha256')
        .update(JSON.stringify({ base, changedPaths: result.changedPaths, facts }))
        .digest('hex');
    result.digest = digest(after.facts);
    if (digest(before.facts) !== result.digest) result.reasons.push('inputs-unstable');
    if (before.unsupported || after.unsupported) result.reasons.push('unsupported-input');
  } catch {
    result.reasons.push('inputs-unreadable');
  }
  result.complete = result.reasons.length === 0;
  return result;
}
