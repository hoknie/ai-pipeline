import type { Attempt, Group, RunState, SelectedRuntime } from '../../types/index.ts';
import { continuationApplies } from './budget.ts';
import type { Ctx } from '../events.ts';
import { stopEscalation } from './escalation.ts';

/** Conflicting identity is a terminal fence, never a runtime-chain failure. */
export function finishSessionConflict(m: Ctx, group: Group, attempt: Attempt): boolean {
  if (
    !continuationApplies(m.state, group, attempt.stepId) ||
    !group.singleUnit?.admissions.find((owner) => owner.attemptSeq === attempt.seq)?.sessionMismatch
  )
    return false;
  attempt.status = 'failed';
  attempt.reason = {
    kind: 'spawn',
    message: 'The CLI reported conflicting conversation identities',
  };
  stopEscalation(group, attempt, 'session_mismatch');
  return true;
}

/** Explain a pure assignment incompatibility before effects inspect private history. */
export function explainFreshUnitConversation(
  state: RunState,
  group: Group,
  last: Attempt | undefined,
  selected: SelectedRuntime,
  specialist: string,
  requested: boolean,
  resumeSession: string | null,
): void {
  if (!requested || resumeSession !== null || !continuationApplies(state, group) || !last) return;
  const reason =
    last.specialist !== specialist
      ? 'specialist_changed'
      : last.runtime !== selected.runtime
        ? 'runtime_changed'
        : last.provider !== selected.provider
          ? 'provider_changed'
          : last.model !== selected.model
            ? 'model_changed'
            : last.variant !== selected.variant || last.reasoningEffort !== selected.reasoningEffort
              ? 'options_changed'
              : 'history_unavailable';
  group.warnings.push(`Full implementation continuation: ${reason}`);
}
