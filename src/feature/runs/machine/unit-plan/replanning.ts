import type { Step } from '../../../swarm-config/types/index.ts';
import {
  specialistOfStep,
  stepsOf,
  type Attempt,
  type Group,
  type Run,
} from '../../types/index.ts';
import type { Ctx } from '../events.ts';

/** A review decision, including a human-authorized retry, must reach the plan's author. */
export function replanningStep(m: Ctx, group: Group, attempt: Attempt): number {
  const { run } = m.state;
  return replanningIndex(run, group, stepsOf(run, group)[attempt.stepIndex]?.onReject);
}

export function replanningIndex(
  run: Run,
  group: Group,
  reject: Step['onReject'] | undefined,
): number {
  if (!group.unitPlan || !reject || run.unitPlan?.stepId !== reject.goto) return -1;
  const steps = stepsOf(run, group);
  if (reject.review?.recoveryStep)
    return steps.findIndex((step) => step.id === reject.review!.recoveryStep);
  const target = steps.findIndex((step) => step.id === reject.goto);
  return steps.findIndex(
    (step, index) => index < target && specialistOfStep(run, group, step)?.permissions === 'read',
  );
}
