import { lstat, opendir, readlink, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

import { runGit, runGitBuffer } from '../runner.ts';
import {
  verificationFileDigest,
  verificationInputBudget,
  verificationInputLimits,
  type VerificationInputBudget,
} from './bounded.ts';

export interface GitInputSnapshot {
  facts: unknown[];
  unsupported: boolean;
}

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Canonical cwd is checked without putting it into an error message. */
export async function verificationCwd(root: string, cwd: string): Promise<string> {
  const canonicalRoot = await realpath(root);
  const canonical = await realpath(resolve(root, cwd));
  if (!within(canonicalRoot, canonical)) throw new Error('Invalid verification cwd');
  return canonical;
}

async function outputPaths(root: string, outputs: readonly string[]): Promise<Set<string>> {
  const paths = new Set<string>();
  for (const output of outputs) {
    const path = resolve(root, output);
    if (!within(root, path) || path === root) throw new Error('Invalid output exclusion');
    const name = relative(root, path).split(sep).join('/');
    if (name === '.git' || name.startsWith('.git/')) throw new Error('Invalid output exclusion');
    const ignored = await runGit(
      root,
      ['check-ignore', '--no-index', '--quiet', '--', `${name}/`],
      {
        allowFailure: true,
      },
    );
    if (ignored.code !== 0) throw new Error('Output exclusion is not ignored');
    paths.add(name);
  }
  return paths;
}

async function walk(
  root: string,
  path: string,
  excluded: Set<string>,
  snapshot: GitInputSnapshot,
  budget: VerificationInputBudget,
): Promise<void> {
  budget.check?.();
  const name = relative(root, path).split(sep).join('/');
  if (excluded.has(name) || name === '.git' || name.startsWith('.git/')) return;
  if (++budget.entries > verificationInputLimits.entries)
    throw new Error('Verification input limit exceeded');
  const stat = await lstat(path);
  const mode = stat.mode & 0o7777;
  if (stat.isDirectory()) {
    snapshot.facts.push(['directory', name, mode]);
    const children: Buffer[] = [];
    // Latin-1 preserves raw filename bytes without an unbounded readdir allocation.
    const directory = await opendir(path, { encoding: 'latin1' });
    for await (const child of directory) {
      budget.check?.();
      if (children.length + budget.entries >= verificationInputLimits.entries)
        throw new Error('Verification input limit exceeded');
      children.push(Buffer.from(child.name, 'latin1'));
    }
    for (const child of children.sort(Buffer.compare)) {
      if (!Buffer.from(child.toString('utf8')).equals(child)) {
        snapshot.unsupported = true;
        continue;
      }
      await walk(root, resolve(path, child.toString('utf8')), excluded, snapshot, budget);
    }
  } else if (stat.isFile()) {
    snapshot.facts.push(['file', name, mode, await verificationFileDigest(path, budget)]);
  } else if (stat.isSymbolicLink()) {
    snapshot.facts.push(['symlink', name, mode, await readlink(path)]);
    // The referent can escape the tree, including through another symlink.
    snapshot.unsupported = true;
  } else {
    snapshot.facts.push(['unsupported', name, mode]);
    snapshot.unsupported = true;
  }
}

/** Ephemeral raw facts: caller MUST authenticate before storing anything. */
export async function readGitVerificationInputs(
  directory: string,
  provenIgnoredOutputs: readonly string[],
  budget: VerificationInputBudget = verificationInputBudget(),
): Promise<GitInputSnapshot> {
  budget.check?.();
  const root = await realpath(directory);
  const args = [
    ['rev-parse', '--show-toplevel'],
    ['rev-parse', '--verify', 'HEAD'],
    ['ls-files', '--stage', '-z'],
    ['ls-tree', '-r', '-z', 'HEAD'],
    ['config', '--null', '--list', '--show-origin'],
  ];
  // Independent read-only queries share a fixed total budget. Parallel collection
  // avoids five process-start latencies per sample; large individual inputs fail closed.
  const facts = await Promise.all(
    args.map((command) =>
      runGitBuffer(root, command, {
        maxBuffer: Math.floor(verificationInputLimits.metadataBytes / args.length),
      }),
    ),
  );
  if (
    facts.reduce((size, value) => size + value.byteLength, 0) >=
    verificationInputLimits.metadataBytes
  )
    throw new Error('Verification input limit exceeded');
  if ((await realpath(facts[0]!.toString().trim())) !== root)
    throw new Error('Verification directory is not a worktree root');
  const excluded = await outputPaths(root, provenIgnoredOutputs);
  budget.check?.();
  const index = facts[2]!.toString('utf8').split('\0');
  const head = facts[3]!.toString('utf8').split('\0');
  for (const entry of [...index, ...head]) {
    const path = entry.slice(entry.indexOf('\t') + 1);
    if ([...excluded].some((output) => path === output || path.startsWith(`${output}/`)))
      throw new Error('Tracked inputs cannot be excluded');
  }
  const snapshot: GitInputSnapshot = {
    facts: facts.map((value, index) => ['git', index, value.toString('base64')]),
    unsupported:
      [...index, ...head].some((entry) => entry.startsWith('160000 ')) ||
      [facts[2]!, facts[3]!].some((bytes) => !Buffer.from(bytes.toString('utf8')).equals(bytes)),
  };
  // Explicit absence is distinct from empty bytes, including staged deletions still in HEAD.
  const paths = new Set(
    [...index, ...head].filter(Boolean).map((entry) => entry.slice(entry.indexOf('\t') + 1)),
  );
  for (const path of [...paths].sort()) {
    try {
      await lstat(resolve(root, path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      snapshot.facts.push(['missing', path]);
    }
  }
  await walk(root, root, excluded, snapshot, budget);
  return snapshot;
}
