import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { attemptDirectory, git } from '../../../../../platform/git/index.ts';
import type { Group, RunState } from '../../../types/index.ts';
import { workspaceOf, worktreePath } from '../worktrees.ts';

function protectedWorkspace(state: RunState, group: Group): boolean {
  return (
    !!state.run.implementationContinuation &&
    state.groups.includes(group) &&
    group.attempts.at(-1)?.stepId === (state.run.singleUnit?.stepId ?? state.run.unitPlan?.stepId)
  );
}

function proofPath(state: RunState, group: Group): string {
  return join(
    dirname(attemptDirectory(workspaceOf(state), state.run.id, group.slug, 1)),
    'workspace-identity.json',
  );
}

async function identity(state: RunState, group: Group): Promise<string> {
  const tree = worktreePath(state, group);
  const root = realpathSync(tree);
  // These read-only facts are independent. Keep every identity check without
  // serializing four git process launches at every prepare/spawn barrier.
  const [topPath, commonPath, repositoryPath, gitPath] = await Promise.all([
    git(tree, 'rev-parse', '--show-toplevel'),
    git(tree, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
    git(state.run.repository, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
    git(tree, 'rev-parse', '--absolute-git-dir'),
  ]);
  const top = realpathSync(topPath);
  const common = realpathSync(commonPath);
  const repository = realpathSync(repositoryPath);
  if (root !== top || common !== repository)
    throw new Error('Implementation workspace belongs to another repository');
  const gitdir = realpathSync(gitPath);
  const directory = statSync(root);
  const metadata = statSync(gitdir);
  return JSON.stringify({
    root,
    gitdir,
    dev: directory.dev,
    ino: directory.ino,
    gitDev: metadata.dev,
    gitIno: metadata.ino,
  });
}

/** Validate before any ensure/create or launch-time write; missing proof fails closed after spawn. */
export async function verifyWorkspaceIdentity(state: RunState, group: Group): Promise<void> {
  if (!protectedWorkspace(state, group)) return;
  const priorWriter = group.singleUnit?.admissions.some((owner) => owner.spawned);
  let expected: string;
  try {
    expected = readFileSync(proofPath(state, group), 'utf8');
  } catch {
    if (!priorWriter) return;
    throw new Error('Interrupted implementation workspace identity is unavailable');
  }
  if ((await identity(state, group)) !== expected)
    throw new Error('Interrupted implementation workspace was replaced');
}

/** The proof is outside the disposable worktree and is never refreshed to authorize a replacement. */
export async function pinWorkspaceIdentity(state: RunState, group: Group): Promise<void> {
  if (!protectedWorkspace(state, group)) return;
  await verifyWorkspaceIdentity(state, group);
  const proof = await identity(state, group);
  const path = proofPath(state, group);
  mkdirSync(dirname(path), { recursive: true });
  try {
    writeFileSync(path, proof, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    await verifyWorkspaceIdentity(state, group);
  }
}
