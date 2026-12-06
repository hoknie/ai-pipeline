import type { ContinuationEnvelope } from '../../../agents/types/index.ts';
import type { Attempt } from '../attempt.ts';
import type { Group } from '../group.ts';
import { decisionQuestion, outcomeSummary } from '../input.ts';
import type { RunState } from '../run.ts';
import { projectContinuation } from './project.ts';

/** The stored envelope is a cursor only. Rebuild records for this exact worker identity. */
export function continuationForAttempt(
  state: RunState,
  group: Group,
  attempt: Attempt,
): ContinuationEnvelope | undefined {
  if (!attempt.input.continuationEnvelope) return undefined;
  const history = {
    ...group,
    attempts: group.attempts.filter((a) => a.seq < attempt.seq),
    decisions: group.decisions.slice(
      0,
      attempt.input.continuationEnvelope.provenance.decisionCount ??
        attempt.input.decisionCount ??
        group.decisions.length,
    ),
  };
  const envelope = projectContinuation(
    state.run,
    history,
    {
      stepIndex: attempt.stepIndex,
      resume: !!attempt.resumeSession,
      feedback: attempt.input.feedback,
      humanAnswer: attempt.input.humanAnswer,
      message: attempt.input.message,
      reviewed: attempt.input.reviewed,
      ...(attempt.input.review?.role === 'recovery'
        ? { recoveryFor: attempt.input.review.reviewerStep }
        : {}),
    },
    attempt.input,
    historicalPrompt(group, attempt) ||
      'Historical instructions unavailable for this attempt revision. Do not substitute the current variant instructions.',
    (source) => outcomeSummary(history, source),
    state.split?.task ?? group.task,
    (decision) => (attempt.input.review ? decisionQuestion(history, decision) : decision.question),
  );
  envelope.provenance.generation = attempt.generation;
  return envelope;
}

/** Follow only saved, backwards, compatible links; never borrow variant instructions. */
function historicalPrompt(group: Group, attempt: Attempt): string | undefined {
  let current = attempt;
  while (!current.input.prompt) {
    const link = current.input.continuation;
    if (!link) return undefined;
    const parent = group.attempts.find((a) => a.seq === link.afterSeq);
    if (
      !parent ||
      parent.seq >= current.seq ||
      parent.stepId !== current.stepId ||
      parent.specialist !== current.specialist ||
      parent.generation !== link.generation
    )
      return undefined;
    current = parent;
  }
  return current.input.prompt;
}
