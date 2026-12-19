import type { StepInput } from '../../../../agents/types/index.ts';
import type { EffectDependencies, Prepared } from '../context.ts';
import { continuationForAttempt } from '../../../types/continuation/delivery.ts';

/** Read immediately before spawn, not when the persisted input/session mode was chosen. */
export async function loadContinuationFacts(deps: EffectDependencies, prepared: Prepared) {
  if (!prepared.attempt.input.continuationEnvelope || !deps.continuationFacts) return;
  const { state, group, attempt, worktree } = prepared;
  prepared.continuationFacts = await deps.continuationFacts(state, group, attempt, worktree);
}

/** Derived facts and advisory notes never enter the persisted attempt input. */
export function launchInput(
  prepared: Pick<
    Prepared,
    'state' | 'group' | 'attempt' | 'checkpoint' | 'continuationFacts' | 'revisionChecks'
  >,
): StepInput {
  const { input } = prepared.attempt;
  const envelope = continuationForAttempt(prepared.state, prepared.group, prepared.attempt);
  return {
    ...input,
    ...(prepared.revisionChecks ? { checkObservations: [prepared.revisionChecks] } : {}),
    ...(prepared.checkpoint ? { checkpoint: prepared.checkpoint } : {}),
    ...(envelope
      ? {
          continuationEnvelope: {
            ...envelope,
            ...(prepared.continuationFacts ? { facts: prepared.continuationFacts } : {}),
          },
        }
      : {}),
  };
}
