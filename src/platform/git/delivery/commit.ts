import { createHash, randomBytes } from 'node:crypto';

import { authorEnvironment } from '../authorship.ts';
import { CONFLICT_REASON, applyToWorktree, pathPatch, probe, treeWith } from '../patch.ts';
import type { PreparedChange } from '../patch.ts';
import { runGit } from '../runner.ts';
import { deliveryApplied, deliveryBlock, lateChanges } from '../user-state.ts';
import { under } from '../workspace.ts';
import type { DeliveryOutcome, DeliveryRequest } from './deliver.ts';
import {
  blockedWorkingState,
  revisionEntries,
  sameEntry,
  workingState,
  workingValue,
} from './entries.ts';
import {
  advanceDelivery,
  completedDelivery,
  enterDelivery,
  forgetDelivery,
  readDelivery,
  recordCompleted,
  recordDelivery,
  repositoryPath,
  type PendingDelivery,
} from './journal.ts';
import { resumeDelivery } from './recovery.ts';
import { publishPaths, readHead, type DeliveryPaths, type HeadState } from './update.ts';

const ELSEWHERE =
  'an interrupted delivery of another run is pending in this repository; retry it first';

/** Identity of a delivery request: a journal of another request is never finished by it. */
async function deliveryKey(
  request: DeliveryRequest,
  prepared: PreparedChange,
  files: string[],
  written: string[],
): Promise<string> {
  return createHash('sha256')
    .update(
      JSON.stringify({
        runRef: request.runRef,
        mode: request.mode,
        base: prepared.base,
        tree: prepared.tree,
        include: request.include ?? [],
        files,
        written,
      }),
    )
    .digest('hex');
}

/** Commits the run files on HEAD, then moves the branch, the index and the files together. */
export async function deliverCommit(
  request: DeliveryRequest,
  prepared: PreparedChange,
  patches: string[],
  files: string[],
  written: string[],
  include: string[],
  directory: string,
): Promise<DeliveryOutcome> {
  const { repository } = request;
  const key = await deliveryKey(request, prepared, files, written);
  const release = enterDelivery(key);
  try {
    const pending = await readDelivery(repository);
    if (pending !== null && pending.journal.key !== key)
      return { kind: 'refused', reason: ELSEWHERE, files: [] };
    if (pending !== null) {
      const resumed = await resumeDelivery(repository, pending);
      if (resumed.kind === 'refused') return resumed;
      if (resumed.kind === 'applied')
        return await finish(repository, prepared, files, include, directory, resumed.pending, key);
    }
    return await deliver(request, prepared, patches, files, written, include, directory, key);
  } finally {
    release();
  }
}

/** Delivers the run when no interrupted delivery of it needs finishing first. */
async function deliver(
  request: DeliveryRequest,
  prepared: PreparedChange,
  patches: string[],
  files: string[],
  written: string[],
  include: string[],
  directory: string,
  key: string,
): Promise<DeliveryOutcome> {
  const { repository } = request;
  // A request that already finished is not delivered again: its include paths stay as the user
  // left them. Only a delivery whose commit is still in HEAD counts as finished.
  const done = await completedDelivery(repository, key);
  if (done !== null && (await holdsCommit(repository, done.commit)))
    return { kind: 'applied', files, conflicts: [], commit: done.commit, userEdits: [] };
  // HEAD may already hold the result of the run: the include paths still have to be delivered,
  // while later edits or re-staging of a delivered file by the user stay theirs.
  if (await deliveryApplied(repository, prepared.tree, written))
    return await finish(repository, prepared, files, include, directory, null, key);
  const block = await deliveryBlock(repository, written, written);
  if (block) return { kind: 'refused', reason: block.reason, files: block.files };
  if (!request.force) {
    const conflicts = await probe(repository, patches, directory, include);
    if (conflicts.length > 0)
      return { kind: 'refused', reason: CONFLICT_REASON, files: conflicts, conflict: true };
  }
  // The commit is the tree of HEAD with the run files only; the user's working copy never joins.
  const head = await readHead(repository);
  const built = await treeWith(
    repository,
    head.commit,
    [await pathPatch(repository, prepared.base, prepared.tree, written, directory, 'commit')],
    directory,
    'delivery',
  );
  if (built.kind === 'conflict') {
    if (!request.force)
      return { kind: 'refused', reason: CONFLICT_REASON, files: built.files, conflict: true };
    const conflicts = await applyToWorktree(repository, patches, directory, include);
    return {
      kind: 'applied',
      files,
      conflicts: [...new Set([...built.files, ...conflicts])].sort(),
      commit: null,
      userEdits: [],
    };
  }
  const late = await lateChanges(repository, written);
  if (late.length > 0)
    return {
      kind: 'refused',
      reason: 'your index or working tree changed during the delivery; retry',
      files: late,
    };
  return publish(request, prepared, files, written, include, directory, head, built.tree, key);
}

/** Publishes a new delivery commit and finishes the include paths of the run. */
async function publish(
  request: DeliveryRequest,
  prepared: PreparedChange,
  files: string[],
  written: string[],
  include: string[],
  directory: string,
  head: HeadState,
  tree: string,
  key: string,
): Promise<DeliveryOutcome> {
  const { repository } = request;
  const commit = await commitDelivery(repository, tree, head.commit, request);
  const paths: DeliveryPaths = { parent: head.commit, commit, files: written };
  // The temporary index is recorded before the checkout starts: its finished file proves that this
  // delivery ran its checkout even when a stop comes before the phase says so.
  const token = randomBytes(16).toString('hex');
  const checkout = `aip-commit-delivery-${token}.index`;
  let journal = await recordDelivery(repository, {
    key,
    branch: head.branch,
    commit,
    parent: head.commit,
    files: written,
    phase: 'prepared',
    checkout: { index: checkout, token },
  });
  const published = await publishPaths(repository, head, { branch: head.branch, commit }, paths, {
    index: await repositoryPath(repository, checkout),
    token,
    recorded: async () => {
      journal = await advanceDelivery(repository, journal, 'update');
    },
  });
  if (published.kind === 'refused') {
    // The record of a delivery that could not put the index back stays for the retry that heals it.
    if (published.restored) await forgetDelivery(repository, journal);
    return { kind: 'refused', reason: published.reason, files: published.files };
  }
  const phase = await advanceDelivery(repository, journal, 'published');
  return await finish(repository, prepared, files, include, directory, phase, key);
}

/**
 * Applies the include paths of the run and retires the journal: they are never committed, only the
 * files get them, and only after the branch holds the delivery. A path that already holds the
 * content of the run is left alone, so a repeated delivery never rewrites an include path. The
 * finished delivery is remembered, so a repeat after the user moved an include path back does not
 * write it again.
 */
async function finish(
  repository: string,
  prepared: PreparedChange,
  files: string[],
  include: string[],
  directory: string,
  journal: PendingDelivery | null,
  key: string,
): Promise<DeliveryOutcome> {
  const includeFiles = files.filter((file) => under(file, include));
  const conflicts = await applyInclude(repository, prepared, includeFiles, include, directory);
  const commit = journal?.journal.commit ?? (await currentCommit(repository));
  // Only a delivery whose include paths are written is remembered: a path the user blocks is
  // retried by the next request instead of being skipped as already delivered.
  if (conflicts.length === 0) await recordCompleted(repository, { key, commit });
  if (journal !== null) await forgetDelivery(repository, journal);
  return { kind: 'applied', files, conflicts, commit, userEdits: [] };
}

/** Whether `commit` is still in the history HEAD grows from: a reset delivery is delivered again. */
async function holdsCommit(repository: string, commit: string): Promise<boolean> {
  const result = await runGit(repository, ['merge-base', '--is-ancestor', commit, 'HEAD'], {
    allowFailure: true,
  });
  return result.code === 0;
}

async function applyInclude(
  repository: string,
  prepared: PreparedChange,
  includeFiles: string[],
  include: string[],
  directory: string,
): Promise<string[]> {
  if (includeFiles.length === 0) return [];
  const [tree, work] = await Promise.all([
    revisionEntries(repository, prepared.tree, includeFiles),
    Promise.all(includeFiles.map((file) => workingState(repository, file))),
  ]);
  const pending: string[] = [];
  const blocked: string[] = [];
  for (const [position, file] of includeFiles.entries()) {
    const state = work[position]!;
    if (blockedWorkingState(state)) {
      // An include path that is a directory or unreadable is the user's: it is never written over.
      blocked.push(file);
      continue;
    }
    if (!sameEntry(workingValue(state), tree[position] ?? null)) pending.push(file);
  }
  if (pending.length === 0) return [...new Set(blocked)].sort();
  const patch = await pathPatch(
    repository,
    prepared.base,
    prepared.tree,
    pending,
    directory,
    'inc',
  );
  if (patch === null) return [...new Set(blocked)].sort();
  const conflicts = await applyToWorktree(repository, [patch], directory, include);
  return [...new Set([...blocked, ...conflicts])].sort();
}

async function currentCommit(repository: string): Promise<string> {
  return (await runGit(repository, ['rev-parse', 'HEAD^{commit}'])).stdout.trim();
}

/** The delivery commit: the tree made of HEAD and the run files, on top of HEAD. */
async function commitDelivery(
  repository: string,
  tree: string,
  parent: string,
  request: DeliveryRequest,
): Promise<string> {
  return (
    await runGit(repository, ['commit-tree', tree, '-p', parent, '-m', request.message], {
      env: authorEnvironment(request.identity),
    })
  ).stdout.trim();
}
