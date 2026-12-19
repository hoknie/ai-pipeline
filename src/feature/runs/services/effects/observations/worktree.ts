import { worktreeChanges } from '../../../../../platform/git/index.ts';
import {
  stepsOf,
  type Group,
  type ManagedLiveDiffView,
  type RunState,
} from '../../../types/index.ts';
import { worktreePath } from '../worktrees.ts';

interface WorktreeScope {
  runId: string;
  group: string;
  step: string;
  attempt?: number | undefined;
}

function ownsWorktree(state: RunState, group: Group, scope: WorktreeScope): boolean {
  if (
    scope.attempt !== undefined ||
    scope.runId !== state.run.id ||
    scope.group !== group.slug ||
    !state.groups.includes(group) ||
    scope.step !== (state.run.unitPlan?.stepId ?? state.run.singleUnit?.stepId)
  )
    return false;
  const steps = stepsOf(state.run, group);
  const last = group.attempts.at(-1);
  const current =
    last?.status === 'running'
      ? last.stepId
      : (steps[group.pending?.stepIndex ?? -1]?.id ?? last?.stepId);
  return current === scope.step;
}

export async function readManagedWorktree(
  state: RunState,
  group: Group,
  scope: WorktreeScope,
  now: () => number,
): Promise<ManagedLiveDiffView | undefined> {
  if (!ownsWorktree(state, group, scope)) return undefined;
  const repository = state.run.repository;
  const tree = worktreePath(state, group);
  const seq = group.attempts.at(-1)?.seq;
  const generation = group.attempts.at(-1)?.generation;
  const counts = state.run.cleanedAt !== null ? null : await worktreeChanges(repository, tree);
  if (!ownsWorktree(state, group, scope)) return undefined;
  const current = group.attempts.at(-1);
  // Elapsed/usage updates frequently advance the CAS revision while Git is reading.
  // This dated sample is not a CAS token; discard it only if its owner or tree changed.
  const unchanged =
    current?.seq === seq &&
    current?.generation === generation &&
    state.run.repository === repository &&
    worktreePath(state, group) === tree &&
    state.run.cleanedAt === null;
  return { readAt: now(), counts: unchanged ? counts : null };
}
