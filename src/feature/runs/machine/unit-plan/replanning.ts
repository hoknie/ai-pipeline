import { specialistOfStep, stepsOf, type Attempt, type Group } from '../../types/index.ts';
import type { Ctx } from '../events.ts';

/** A review decision, including a human-authorized retry, must reach the plan's author. */
export function replanningStep(m: Ctx, group: Group, attempt: Attempt): number {
  const steps = stepsOf(m.state.run, group);
  const reject = steps[attempt.stepIndex]?.onReject;
  if (!group.unitPlan || !reject || m.state.run.unitPlan?.stepId !== reject.goto) return -1;
  if (reject.review?.recoveryStep)
    return steps.findIndex((step) => step.id === reject.review!.recoveryStep);
  const target = steps.findIndex((step) => step.id === reject.goto);
  return steps.findIndex(
    (step, index) =>
      index < target && specialistOfStep(m.state.run, group, step)?.permissions === 'read',
  );
}
