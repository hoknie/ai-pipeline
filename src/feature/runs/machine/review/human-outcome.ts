import { rejected } from '../../../../platform/errors/index.ts';
import { managedReviewOf } from '../../../swarm-config/types/index.ts';
import { freshPending, stepsOf, type Attempt, type Group, type Run } from '../../types/index.ts';
import type { Ctx } from '../events.ts';
import { replanningIndex } from '../unit-plan/replanning.ts';
import { finishStep } from './completion.ts';

type Outcome =
  | { kind: 'approve' }
  | { kind: 'changes'; feedback: string; stepIndex: number; recoveryFor?: string };

export function managedReviewAnswer(
  run: Run,
  group: Group,
  attempt: Attempt | undefined,
  answer: string,
): Outcome | null {
  if (
    group.humanOnly !== 'review' ||
    !attempt ||
    attempt.status !== 'finished' ||
    group.pending?.stepIndex !== attempt.stepIndex ||
    attempt.stepId !== (run.unitPlan?.stepId ?? run.singleUnit?.stepId) ||
    attempt.report?.handoff !== 'accepted'
  )
    return null;
  if (/^approve(?:d)?$/i.test(answer.trim())) return { kind: 'approve' };
  const feedback = /^request changes:\s*([\s\S]+)$/i.exec(answer.trim())?.[1]?.trim();
  if (!feedback) throw rejected('Answer `approve` or `request changes: <what to change>`');
  if (!run.unitPlan) return { kind: 'changes', feedback, stepIndex: attempt.stepIndex };

  const reviewer = managedReviewOf(stepsOf(run, group), attempt.stepId);
  const stepIndex = replanningIndex(run, group, reviewer?.onReject);
  if (!reviewer || stepIndex < 0)
    throw rejected('No planning step is configured for the requested changes');
  return { kind: 'changes', feedback, stepIndex, recoveryFor: reviewer.id };
}

/** Approval releases the same exact handoff; changes use the existing repair/replanning route. */
export function applyManagedReview(m: Ctx, group: Group, attempt: Attempt, outcome: Outcome): void {
  if (outcome.kind === 'approve') {
    group.pending!.reviewed = true;
    finishStep(m, group, attempt, attempt.report!);
  } else {
    group.pending = {
      ...freshPending(outcome.stepIndex),
      feedback: outcome.feedback,
      ...(outcome.recoveryFor ? { recoveryFor: outcome.recoveryFor } : {}),
    };
  }
}
