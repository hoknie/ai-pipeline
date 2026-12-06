import { createHash } from 'node:crypto';
import { existingPaths } from '../workspace.ts';
import { runGitBuffer } from '../runner.ts';
import { verificationInputLimits, verificationInputBudget } from './bounded.ts';
import { readGitVerificationInputs, type GitInputSnapshot } from './inputs.ts';
import { verificationHandoffFacts } from './handoff.ts';

/** Structural counterpart of the feature's pure witness; platform never imports features. */
export interface GitVerificationSnapshot {
  readonly id: string;
  readonly facts: readonly unknown[];
  readonly files: readonly {
    readonly path: string;
    readonly mode: number;
    readonly digest: string;
  }[];
  readonly submittedPaths: readonly string[];
}

function manifest(facts: readonly unknown[]): GitVerificationSnapshot['files'] {
  return facts.flatMap((fact) => {
    const entry = fact as unknown[];
    return entry[0] === 'file'
      ? [
          Object.freeze({
            path: entry[1] as string,
            mode: entry[2] as number,
            digest: entry[3] as string,
          }),
        ]
      : [];
  });
}

function snapshotIdentity(facts: readonly unknown[], submittedPaths: readonly string[]): string {
  // Memory-only identity, authenticated inside the opaque collector HMAC. No raw facts persist.
  return createHash('sha256')
    .update(JSON.stringify([facts, submittedPaths]))
    .digest('hex');
}

export function matchesVerificationSnapshot(
  witness: GitVerificationSnapshot | undefined,
  snapshot: GitInputSnapshot,
  handoff = false,
): boolean {
  if (
    !witness?.id ||
    witness.id !== snapshotIdentity(witness.facts, witness.submittedPaths) ||
    snapshot.unsupported ||
    JSON.stringify(witness.files) !== JSON.stringify(manifest(witness.facts))
  )
    return false;
  const project = (facts: readonly unknown[]) =>
    handoff ? verificationHandoffFacts([...facts]) : facts;
  return JSON.stringify(project(witness.facts)) === JSON.stringify(project(snapshot.facts));
}

/** Capture all source facts, not just parser-selected files. The returned object is memory-only. */
export async function captureVerificationSnapshot(
  tree: string,
  outputs: readonly string[] = [],
  include: string[] = [],
  checkPreparation?: () => void,
): Promise<GitVerificationSnapshot> {
  const budget = verificationInputBudget();
  budget.check = checkPreparation;
  const before = await readGitVerificationInputs(tree, outputs, budget);
  checkPreparation?.();
  const tracked = await runGitBuffer(
    tree,
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { maxBuffer: verificationInputLimits.metadataBytes },
  );
  const extra = existingPaths(tree, include);
  checkPreparation?.();
  const forced = extra.length
    ? await runGitBuffer(
        tree,
        ['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', ...extra],
        { maxBuffer: verificationInputLimits.metadataBytes },
      )
    : Buffer.alloc(0);
  const facts = Object.freeze(before.facts.map((fact) => Object.freeze([...(fact as unknown[])])));
  const files = Object.freeze(manifest(facts));
  const available = new Set(files.map((file) => file.path));
  const submittedPaths = Object.freeze(
    [
      ...new Set(
        Buffer.concat([tracked, forced])
          .toString('utf8')
          .split('\0')
          .filter((path) => path && available.has(path)),
      ),
    ].sort(),
  );
  const witness = Object.freeze({
    id: snapshotIdentity(facts, submittedPaths),
    facts,
    files,
    submittedPaths,
  });
  if (
    !matchesVerificationSnapshot(witness, before) ||
    !matchesVerificationSnapshot(witness, await readGitVerificationInputs(tree, outputs, budget))
  )
    throw new Error('verification snapshot is unsupported or unstable');
  checkPreparation?.();
  return witness;
}

/** Read immutable object IDs/bytes. Mutable index/worktree endpoint checks cannot prove this. */
export async function verifySnapshotSubmission(
  tree: string,
  commit: string,
  witness: GitVerificationSnapshot,
): Promise<void> {
  if (!/^[a-f0-9]{40,64}$/.test(commit)) throw new Error('invalid submitted object ID');
  const raw = await runGitBuffer(tree, ['ls-tree', '-r', '-z', commit], {
    maxBuffer: verificationInputLimits.metadataBytes,
    env: { GIT_NO_REPLACE_OBJECTS: '1' },
  });
  if (!Buffer.from(raw.toString('utf8')).equals(raw))
    throw new Error('submitted tree contains unsupported path bytes');
  const records = raw.toString('utf8').split('\0').filter(Boolean);
  if (records.length > verificationInputLimits.entries)
    throw new Error('submitted tree entry limit exceeded');
  const entries = records.map((entry) => {
    const tab = entry.indexOf('\t');
    const [mode, type, oid] = entry.slice(0, tab).split(' ');
    return { mode, type, oid: oid!, path: entry.slice(tab + 1) };
  });
  if (
    JSON.stringify(entries.map((entry) => entry.path).sort()) !==
    JSON.stringify(witness.submittedPaths)
  )
    throw new Error('submitted tree paths differ from verification snapshot');
  const files = new Map(witness.files.map((file) => [file.path, file]));
  let total = 0;
  for (const entry of entries) {
    const file = files.get(entry.path);
    if (
      !file ||
      entry.type !== 'blob' ||
      !/^[a-f0-9]{40,64}$/.test(entry.oid) ||
      entry.mode !== (file.mode & 0o100 ? '100755' : '100644')
    )
      throw new Error('submitted tree mode differs from verification snapshot');
    const size = Number(
      (
        await runGitBuffer(tree, ['cat-file', '-s', entry.oid], {
          maxBuffer: 64,
          env: { GIT_NO_REPLACE_OBJECTS: '1' },
        })
      )
        .toString()
        .trim(),
    );
    if (
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > verificationInputLimits.fileBytes ||
      total + size > verificationInputLimits.totalBytes
    )
      throw new Error('submitted tree byte limit exceeded');
    const bytes = await runGitBuffer(tree, ['cat-file', 'blob', entry.oid], {
      maxBuffer: verificationInputLimits.fileBytes,
      env: { GIT_NO_REPLACE_OBJECTS: '1' },
    });
    total += bytes.length;
    if (
      bytes.length !== size ||
      total > verificationInputLimits.totalBytes ||
      createHash('sha256').update(bytes).digest('hex') !== file.digest
    )
      throw new Error('submitted tree bytes differ from verification snapshot');
  }
}
