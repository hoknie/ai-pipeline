import {
  attemptStepLabel,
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
  const final =
    group.unitPlan?.final?.status === 'passed' && attempt.stepId === m.state.run.unitPlan?.stepId;
  const reviewed = attempt.input.reviewed || (final && group.pending?.reviewed);
  const step = stepsOf(m.state.run, group)[attempt.stepIndex];
  if (step?.humanReview && !reviewed) {
    askHuman(
      group,
      attempt.stepIndex,
      reviewQuestion(attemptStepLabel(m.state, group, attempt), report.summary),
      null,
      'review',
    );
    if (final) group.pending!.deferredVerdict = attempt.seq;
    return;
  }
  if (finishRecovery(group, attempt, stepsOf(m.state.run, group))) return;
  advanceStep(m, group, attempt.stepIndex);
}
