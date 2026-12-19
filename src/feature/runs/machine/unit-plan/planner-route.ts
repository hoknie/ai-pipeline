import type { ReviewAssignment } from '../../../agents/types/index.ts';
import {
  modelIdProblem,
  stepSpecialist,
  type Specialist,
  type Step,
} from '../../../swarm-config/types/index.ts';
import {
  freshPending,
  isSkipped,
  specialistOfStep,
  type Group,
  type Pending,
  type Run,
} from '../../types/index.ts';
import { plannedRuntime } from '../issuance/runtime.ts';

/** The authorization for both plan submissions and replacement of an assigned recovery. */
export function isPlanRecovery(
  stepId: string | undefined,
  steps: readonly Pick<Step, 'id' | 'onReject'>[],
  review: ReviewAssignment | undefined,
): boolean {
  return (
    stepId !== undefined &&
    review?.role === 'recovery' &&
    steps.some((step) => step.id === review.reviewerStep && step.onReject?.goto === stepId)
  );
}

export function canLaunchPlanLeg(
  run: Run,
  specialist: Specialist,
  step: string,
  pending: Pending,
  group?: Group,
  unavailable?: ReadonlySet<string>,
): boolean {
  const selection = plannedRuntime(
    run,
    { slug: group?.slug ?? '', attempts: group?.attempts ?? [], pending },
    specialist,
    step,
    new Map(), // Temporary capacity and rate-limit waits are not broken routes.
  );
  if (
    !selection ||
    selection.runtime === 'command' ||
    modelIdProblem(selection.runtime, selection.model)
  )
    return false;
  return unavailable
    ? !unavailable.has(selection.runtime)
    : run.config.runtimes[selection.runtime].enabled !== false;
}

/** A broken mandatory leg cuts off later planners. An unchanged running leg is already issued. */
export function hasPlannerRoute(
  run: Run,
  steps: readonly Pick<Step, 'id' | 'specialist' | 'agent'>[],
  start: number,
  end: number,
  group?: Group,
  options: {
    issued?: number;
    changed?: ReadonlySet<number>;
    unavailable?: ReadonlySet<string>;
  } = {},
): boolean {
  for (let index = start; index < end; index++) {
    const step = steps[index]!;
    if (isSkipped(run, step.id)) continue;
    const specialist = group
      ? specialistOfStep(run, group, step)
      : stepSpecialist(run.config, step);
    if (!specialist) return false;
    if (options.issued !== index) {
      const pending =
        group?.pending?.stepIndex === index && !options.changed?.has(index)
          ? group.pending
          : freshPending(index);
      if (!canLaunchPlanLeg(run, specialist, step.id, pending, group, options.unavailable))
        return false;
    }
    if (specialist.permissions === 'read') return true;
  }
  return false;
}
