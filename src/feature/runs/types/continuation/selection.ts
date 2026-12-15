import type { HumanDecision, ReviewAssignment, StepInput } from '../../../agents/types/index.ts';
import type { Attempt } from '../attempt.ts';
import type { Group } from '../group.ts';

/** Compatibility and CLI-state availability are proved by the caller, not inferred from resume. */
export function continuationOf(
  group: Group,
  stepId: string,
  review: ReviewAssignment | undefined,
  from: Attempt | undefined,
  interrupted = false,
): StepInput['continuation'] {
  const interruptedSource =
    interrupted && ['timeout', 'interrupted', 'network'].includes(from?.reason?.kind ?? '');
  if (
    !review ||
    !from ||
    !group.attempts.includes(from) ||
    from.stepId !== stepId ||
    from.generation === null ||
    !from.sessionId ||
    (!interruptedSource &&
      (from.input.decisionDelivery?.generation !== from.generation ||
        !Number.isInteger(from.input.decisionDelivery.count) ||
        from.input.decisionDelivery.count < 0 ||
        from.input.decisionDelivery.count > group.decisions.length))
  )
    return undefined;
  return {
    generation: from.generation,
    afterSeq: from.seq,
    strategyChanged:
      JSON.stringify(review.strategy) !== JSON.stringify(from.input.review?.strategy),
  };
}

/** Human constraints stay pinned even if an interrupted input was never acknowledged. */
export function inputDecisions(
  group: Group,
  from: Attempt | undefined,
  continuation: boolean,
  question: (decision: HumanDecision) => string,
): HumanDecision[] {
  return group.decisions
    .filter(
      (decision, index) =>
        !continuation ||
        decision.by === 'human' ||
        index >= (from?.input.decisionDelivery?.count ?? 0),
    )
    .map((decision) => ({ ...decision, question: question(decision) }));
}
