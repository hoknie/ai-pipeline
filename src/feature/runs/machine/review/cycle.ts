import {
  reviewStep,
  repeatedBlockers,
  findingsText,
  freshPending,
  openFindings,
  recoveryUsed,
  stagnantRounds,
  stepsOf,
  type Attempt,
  type Group,
} from '../../types/index.ts';
import type { Ctx } from '../events.ts';
import type { Step } from '../../../swarm-config/types/index.ts';
import { replanningStep } from '../unit-plan/replanning.ts';
import { acceptedReviewOwner, decideImplementationProgress } from '../observations/decision.ts';
import type { ImplementationProgressDecision } from '../../types/observations/decision.ts';
import { attachEscalation } from '../unit/escalation.ts';
import { continuationBudget } from '../unit/budget.ts';

/** The question belongs to the reviewer, but pending points back to the repair.
 * Restore the skipped position so normal question cleanup and skipAhead apply. */
export function skipReviewRepair(group: Group, index: number): void {
  if (group.status !== 'needs_human' || group.humanOnly !== 'review_cycle') return;
  const askedBy = group.pending?.askedBy;
  const reviewer = group.attempts.find((attempt) => attempt.seq === askedBy);
  if (reviewer?.stepIndex === index && reviewer.report?.verdict === 'rejected')
    group.pending = freshPending(index);
}

export function finishRecovery(group: Group, attempt: Attempt, steps: Step[]): boolean {
  if (attempt.input.review?.role !== 'recovery') return false;
  const reviewer = steps.find((step) => step.id === attempt.input.review?.reviewerStep);
  if (!reviewer?.onReject) return false;
  group.status = 'queued';
  group.pending = {
    ...freshPending(steps.findIndex((step) => step.id === reviewer.onReject?.goto)),
    // Only an accepted replacement plan starts a different unit, not recovery of another step.
    managedResume: !attempt.report?.plan,
  };
  return true;
}

/** Handles only opt-in cycles; legacy snapshots retain their former routing. */
export function managedRejection(
  m: Ctx,
  group: Group,
  attempt: Attempt,
  feedback: string,
): boolean {
  const steps = stepsOf(m.state.run, group);
  const reject = steps[attempt.stepIndex]?.onReject;
  const policy = reject?.review;
  if (!reject || !policy) return false;
  const rounds = (group.rejections[attempt.stepId] ?? 0) + 1;
  group.rejections[attempt.stepId] = rounds;
  const target = steps.findIndex((step) => step.id === reject.goto);
  const recurring = repeatedBlockers(group, attempt.stepId, policy.stagnantRounds);
  if (recurring.length)
    feedback +=
      '\nReassess the root cause and change strategy for recurring cases: ' + recurring.join(', ');
  const stagnant =
    recurring.length > 0 || stagnantRounds(group, attempt.stepId) >= policy.stagnantRounds;
  const exhausted = rounds > reject.maxRounds;
  const planner = replanningStep(m, group, attempt);
  const recovery = recoveryAdmission(group, steps, attempt.stepId, rounds);
  const plannerSpent =
    planner >= 0 &&
    group.attempts.some(
      (a) => a.input.review?.reviewerStep === attempt.stepId && !!a.input.review.progressRecovery,
    );
  // A closure resets the legacy whole-round heuristic, not the evidence for
  // another still-open finding. Only enforce may change the normal retry.
  const decision =
    m.state.run.implementationProgress?.mode === 'enforce' && !group.humanOnly && !m.state.run.hold
      ? decideImplementationProgress(m.state, group, attempt)
      : null;
  const repeat = decision?.action === 'recovery' ? decision : null;
  if (repeat)
    feedback = `${feedback}\n${repeat.reason}\nEvidence: ${repeat.refs.join(', ')}`.trim();
  group.pending = {
    ...freshPending(planner >= 0 ? planner : target),
    feedback,
    ...(planner >= 0 ? { recoveryFor: attempt.stepId } : { managedResume: true }),
  };
  if (!exhausted && (policy.advanceAfterFix || (!stagnant && !plannerSpent && !repeat))) {
    group.status = 'queued';
    return true;
  }
  if (typeof recovery === 'number') {
    group.status = 'queued';
    group.pending = { ...freshPending(recovery), feedback, recoveryFor: attempt.stepId };
    // Preserve the ownership of an already-required review recovery/replan.
    if (repeat && (!stagnant || recurring.length > 0) && planner < 0)
      stageProgressRecovery(m, group, attempt, repeat, reject.maxRounds - rounds);
    return true;
  }
  const reason = exhausted
    ? `review limit exhausted (${rounds} rejections, limit ${reject.maxRounds})`
    : recurring.length && attempt.input.review?.audit
      ? 'Repeated cause requires a different strategy (' + recovery + ')'
      : plannerSpent
        ? 'The required plan revision needs human authorization after strategy recovery'
        : `review stalled for ${policy.stagnantRounds} revisions${recoveryUsed(group, attempt.stepId) ? ' after strategy recovery' : ''}`;
  if (repeat) {
    attempt.progressDecision = {
      ...repeat,
      mode: 'enforce',
      disposition: 'human_only',
      budget: {
        reserveMs: 0,
        reason: recovery,
        roundsRemaining: Math.max(0, reject.maxRounds - rounds),
      },
    };
  }
  group.status = 'needs_human';
  group.humanOnly = 'review_cycle';
  group.question = `${recurring.length ? 'Recurring cases ' + recurring.join(', ') + '. ' : ''}${reason}. Choose a revised scope, a different implementation strategy or specialist, or explicitly authorize one more attempt. Counters are not reset.\n\n${findingsText(openFindings(group, attempt.stepId))}`;
  group.questions = null;
  group.pending.askedBy = attempt.seq;
  return true;
}

function stageProgressRecovery(
  m: Ctx,
  group: Group,
  attempt: Attempt,
  repeat: ImplementationProgressDecision,
  roundsRemaining: number,
): void {
  const pending = group.pending!;
  pending.progressRecovery = { sourceSeq: attempt.seq, decisionId: repeat.id };
  attempt.progressDecision = {
    ...repeat,
    mode: 'enforce',
    disposition: 'awaiting_exit',
    budget: { ...continuationBudget(m.state, group, m.now), roundsRemaining },
  };
  const owner = acceptedReviewOwner(m.state, group, attempt);
  if (owner && attachEscalation(m.state, owner, attempt.progressDecision))
    pending.stepIndex = owner.stepIndex;
}

/** Both entry points spend the same strategy opportunity. A pre-review request
 * supplies the prospective round, without incrementing actual rejections. */
export function recoveryAdmission(
  group: Group,
  steps: Step[],
  reviewer: string,
  round: number,
): number | string {
  const reject = steps.find((step) => step.id === reviewer)?.onReject;
  if (!reject || round > reject.maxRounds) return 'max_rounds';
  if (group.pending?.recoveryFor === reviewer || recoveryUsed(group, reviewer))
    return 'recovery_used';
  const index = steps.findIndex((step) => step.id === reject.review?.recoveryStep);
  return index >= 0 ? index : 'no_recovery_step';
}

export function followingStep(m: Ctx, group: Group, current: number) {
  const steps = stepsOf(m.state.run, group);
  const reviewer = steps[current + 1];
  const last = group.attempts.at(-1);
  const fixed =
    reviewer?.onReject?.review?.advanceAfterFix &&
    reviewer.onReject.goto === steps[current]?.id &&
    last?.stepIndex === current &&
    last.report?.verdict === 'done' &&
    last.input.review?.role === 'implementation' &&
    last.input.review.reviewerStep === reviewer.id &&
    last.input.review.findings.length > 0;
  const next = current + (fixed ? 2 : 1);

  const step = steps[next];
  if (!step) return null;
  return {
    ...freshPending(next),
    ...(reviewStep(m.state.run, group, step.id) ? { managedResume: true } : {}),
  };
}
