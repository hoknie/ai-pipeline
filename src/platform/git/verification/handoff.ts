import { createHash } from 'node:crypto';
import { git, runGitBuffer } from '../runner.ts';
import { existingPaths } from '../workspace.ts';
import { verificationInputLimits } from './bounded.ts';
import { readGitVerificationInputs } from './inputs.ts';
import { verifySubmittedWorktree } from './submitted.ts';

export interface GitVerificationHandoff {
  head: string;
  content: string;
  paths: string[];
}

export function verificationHandoffFacts(facts: unknown[]): unknown[] {
  return facts.filter((fact) => {
    const entry = fact as unknown[];
    return (
      !(entry[0] === 'git' && [1, 2, 3].includes(entry[1] as number)) && entry[0] !== 'missing'
    );
  });
}

/** Only for a lease-held daemon commit, never a substitute for a receipt fingerprint.
 * HEAD, its tree and the staging index are the three facts commitAll deliberately changes.
 * All file bytes/modes (including ignored inputs), git configuration and absences remain bound.
 */
export async function readVerificationHandoff(
  tree: string,
  outputs: readonly string[],
  include: string[] = [],
): Promise<GitVerificationHandoff> {
  const snapshot = await readGitVerificationInputs(tree, outputs);
  if (snapshot.unsupported) throw new Error('unsupported verification handoff inputs');
  // Tracked deletions disappear from HEAD/index after commit. Walking the entire tree
  // already binds absence, so the auxiliary witness does not need the redundant markers.
  const content = createHash('sha256')
    .update(JSON.stringify(verificationHandoffFacts(snapshot.facts)))
    .digest('hex');
  const files = new Set(
    snapshot.facts.flatMap((fact) => {
      const entry = fact as unknown[];
      return entry[0] === 'file' ? [entry[1] as string] : [];
    }),
  );
  const listing = await runGitBuffer(
    tree,
    ['--no-replace-objects', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { maxBuffer: verificationInputLimits.metadataBytes },
  );
  const extra = existingPaths(tree, include);
  const forced = extra.length
    ? await runGitBuffer(
        tree,
        [
          '--no-replace-objects',
          'ls-files',
          '--others',
          '--ignored',
          '--exclude-standard',
          '-z',
          '--',
          ...extra,
        ],
        { maxBuffer: verificationInputLimits.metadataBytes },
      )
    : Buffer.alloc(0);
  const submitted = Buffer.concat([listing, forced]);
  if (!Buffer.from(submitted.toString('utf8')).equals(submitted))
    throw new Error('unsupported verification handoff paths');
  const paths = [
    ...new Set(
      submitted
        .toString('utf8')
        .split('\0')
        .filter((path) => files.has(path)),
    ),
  ];
  return { head: await git(tree, '--no-replace-objects', 'rev-parse', 'HEAD'), content, paths };
}

/** Prove the submitted ref is exactly the daemon's direct commit of these unchanged bytes. */
export async function verifyVerificationHandoff(
  tree: string,
  ref: string,
  before: GitVerificationHandoff,
  after: GitVerificationHandoff,
): Promise<void> {
  if (before.content !== after.content) throw new Error('verification handoff inputs changed');
  if ((await git(tree, '--no-replace-objects', 'rev-parse', ref)) !== after.head)
    throw new Error('verification handoff submitted revision changed');
  if (
    after.head !== before.head &&
    (await git(tree, '--no-replace-objects', 'rev-list', '--parents', '-n', '1', after.head)) !==
      `${after.head} ${before.head}`
  )
    throw new Error('verification handoff revision is not the daemon commit');
  if (
    (await git(tree, '--no-replace-objects', 'write-tree')) !==
    (await git(tree, '--no-replace-objects', 'rev-parse', `${after.head}^{tree}`))
  )
    throw new Error('verification handoff index differs from submitted revision');
  // Git diff applies clean filters, EOL conversion and index trust flags. It cannot
  // prove that the checked bytes, rather than their normalized form, were submitted.
  await verifySubmittedWorktree(tree, after.head, before.paths);
}
