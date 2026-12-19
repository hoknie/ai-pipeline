import {
  attemptStepLabel,
  freshPending,
  stepsOf,
  type Attempt,
  type Group,
  type Report,
} from '../../types/index.ts';
import type { Ctx } from '../events.ts';
import { advanceStep, askHuman } from '../steps.ts';
import { reviewQuestion } from '../texts.ts';
import { finishRecovery } from './cycle.ts';

/** Both ordinary completion and the final unit gate keep the configured human review. */
export function finishStep(m: Ctx, group: Group, attempt: Attempt, report: Report): void {
  if (attempt.input.review?.audit?.stage === 'design') {
    const index = stepsOf(m.state.run, group).findIndex(
      (s) => s.id === attempt.input.review?.revision?.implementationStep,
    );
    if (index < 0) throw new Error('missing design target');
    group.status = 'queued';
    group.pending = freshPending(index);
    return;
  }
  const managed =
    report.handoff === 'accepted' &&
    attempt.stepId === (m.state.run.unitPlan?.stepId ?? m.state.run.singleUnit?.stepId);
  const reviewed = attempt.input.reviewed || (managed && group.pending?.reviewed);
  const step = stepsOf(m.state.run, group)[attempt.stepIndex];
  if (step?.humanReview && !reviewed) {
    askHuman(
      group,
      attempt.stepIndex,
      reviewQuestion(attemptStepLabel(m.state, group, attempt), report.summary, managed),
      null,
      'review',
    );
    if (managed) group.pending!.deferredVerdict = attempt.seq;
    return;
  }
  if (finishRecovery(group, attempt, stepsOf(m.state.run, group))) return;
  if (managed) report.managedStepCompletedAt = m.now;
  advanceStep(m, group, attempt.stepIndex);
}
