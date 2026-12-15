import { rejected } from '../../../../platform/errors/index.ts';
import type { Attempt } from '../attempt.ts';
import { isServiceGroup, type Group } from '../group.ts';
import type { RunState } from '../run.ts';
import type { SingleUnitView, UnitScope } from './model.ts';

/** Accepted identity, independent of catalogue versions and review rounds. */
export function singleUnitScope(
  state: RunState,
  group: Group,
  attempt: Attempt,
): UnitScope | undefined {
  const unit = group.singleUnit;
  if (
    !unit ||
    (unit.stepId !== attempt.stepId &&
      !(
        state.run.implementationProgress?.mode === 'enforce' &&
        attempt.input.review?.role === 'recovery'
      ))
  )
    return undefined;
  const admission = unit.admissions.find((item) => item.attemptSeq === attempt.seq);
  if (!admission) return undefined;
  const descriptor = admission.assignment ?? unit;
  return {
    runId: state.run.id,
    groupId: group.slug,
    stepId: attempt.stepId,
    unitId: descriptor.unitId,
    planRevision: descriptor.planRevision,
    unitRevision: descriptor.unitRevision,
    inputRev: descriptor.inputRev,
    attemptSeq: attempt.seq,
    generation: admission.generation,
    admissionId: admission.admissionId,
  };
}

export function sameUnitScope(expected: UnitScope, actual: UnitScope | undefined): boolean {
  return (
    actual !== undefined &&
    (Object.keys(expected) as (keyof UnitScope)[]).every((key) => expected[key] === actual[key])
  );
}

/** Token resolution precedes this check; a header never grants authority. */
export function assertUnitScope(
  state: RunState,
  group: Group,
  attempt: Attempt,
  scope: UnitScope | undefined,
): void {
  const expected = singleUnitScope(state, group, attempt);
  if (!expected) {
    if (
      !isServiceGroup(group) &&
      (state.run.singleUnit?.stepId ?? state.run.unitPlan?.stepId) === attempt.stepId
    )
      throw rejected('singleUnit admission is missing');
    return;
  }
  const owner = group.singleUnit!.admissions.at(-1);
  if (
    !sameUnitScope(expected, scope) ||
    owner?.attemptSeq !== attempt.seq ||
    owner.revoked ||
    owner.exited ||
    attempt.status !== 'running' ||
    attempt.reason !== null
  )
    throw rejected('singleUnit scope is stale or admission is revoked');
}

export function singleUnitView(group: Group): SingleUnitView | undefined {
  const unit = group.singleUnit;
  if (!unit) return undefined;
  const { admissions, spentMs, ...descriptor } = unit;
  const last = admissions.at(-1);
  const owner = last
    ? {
        admissionId: last.admissionId,
        attemptSeq: last.attemptSeq,
        generation: last.generation,
        revoked: last.revoked,
        exited: last.exited,
        spawned: last.spawned,
      }
    : null;
  return {
    ...descriptor,
    owner,
    limitMs: unit.budgetMs,
    spentMs,
    remainingMs: Math.max(0, unit.budgetMs - spentMs),
  };
}
