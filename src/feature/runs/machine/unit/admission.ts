import { rejected } from '../../../../platform/errors/index.ts';
import {
  allGroups,
  findGroup,
  isServiceGroup,
  type Attempt,
  type Group,
  type RunState,
} from '../../types/index.ts';
import { sameUnitScope, singleUnitScope, type UnitScope } from '../../types/unit/index.ts';
import { continuationApplies, continuationBudget } from './budget.ts';
import { continuationForAttempt } from '../../types/continuation/delivery.ts';
import { recoveryDescriptor, unitDescriptor } from '../../types/unit-plan/current.ts';
import { markProgressAdmission } from '../observations/apply-decision.ts';
import { escalationClaimProblem, reserveEscalation } from './escalation.ts';

/** The persisted intent is the fence, not a bearer credential. */
export function admitUnit(state: RunState, group: Group, attempt: Attempt): void {
  const review = attempt.input.review;
  const recovery =
    review?.role === 'recovery' && recoveryDescriptor(state, group, review.reviewerStep);
  const descriptor = recovery || unitDescriptor(state, group);
  if (!descriptor || (!recovery && descriptor.stepId !== attempt.stepId) || isServiceGroup(group))
    return;
  const unit = group.singleUnit ?? { ...descriptor, spentMs: 0, admissions: [] };
  const previous = unit.admissions.at(-1);
  if (previous?.attemptSeq === attempt.seq) return;
  if (unit.admissions.some((item) => !item.exited))
    throw rejected('singleUnit previous writer exit is unknown');
  if (
    (state.run.unitPlan && unit.unitId !== descriptor.unitId) ||
    (state.run.unitPlan && unit.planRevision !== descriptor.planRevision)
  ) {
    Object.assign(unit, descriptor);
    delete unit.continuation;
    delete unit.resumeFallbackUsed;
  }
  if (
    state.run.implementationContinuation &&
    unit.admissions.some((item) => item.spawned && !item.runtimeExited)
  )
    throw rejected('singleUnit previous runtime exit telemetry is pending');
  let reservation: { reservedMs: number; deadlineAt: number } | undefined;
  const admissionId = `${state.run.id}/${group.slug}/${attempt.seq}`;
  const escalation = reserveEscalation(state, group, attempt, admissionId);
  if (recovery || continuationApplies(state, group, attempt.stepId)) {
    const budget = continuationBudget(state, group, attempt.startedAt);
    if (budget.reason !== null || unit.continuation?.stopReason)
      throw rejected(
        `implementation continuation budget: ${unit.continuation?.stopReason ?? budget.reason}`,
      );
    unit.continuation ??= { firstAdmittedAt: attempt.startedAt, continuations: 0 };
    if (
      unit.admissions.some(
        (a) =>
          !state.run.unitPlan ||
          (a.assignment?.unitId === descriptor.unitId &&
            a.assignment?.planRevision === descriptor.planRevision),
      )
    )
      unit.continuation.continuations += 1;
    delete unit.continuation.intentSeq;
    delete unit.continuation.reason;
    reservation = {
      reservedMs: budget.reserveMs,
      deadlineAt: attempt.startedAt + budget.reserveMs,
    };
    if (recovery || escalation) markProgressAdmission(group, attempt, budget.reserveMs);
  }
  unit.admissions.push({
    assignment: { ...descriptor },
    admissionId,
    ...(escalation ? { escalation } : {}),
    attemptSeq: attempt.seq,
    generation: attempt.generation,
    elapsedMs: 0,
    revoked: false,
    exited: false,
    spawned: false,
    ...reservation,
  });
  group.singleUnit = unit;
  if (group.unitPlan && !recovery) {
    const current = group.unitPlan.units[group.unitPlan.cursor]!;
    current.status = 'active';
    delete current.reason;
  }
  refreshUnitInput(state, group, attempt);
}

/** Admission owns the exact issued header and cursor, including a refreshed generation. */
function refreshUnitInput(state: RunState, group: Group, attempt: Attempt): void {
  attempt.input.singleUnit = singleUnitScope(state, group, attempt)!;
  if (attempt.input.continuationEnvelope) {
    delete attempt.input.continuationEnvelope.provenance.cursor;
    attempt.input.continuationEnvelope = continuationForAttempt(state, group, attempt)!;
  }
}

/** Logical retirement revokes immediately; only a physical exit releases the fence. */
export function reconcileUnitAdmissions(
  state: RunState,
  exited?: { group: string; seq: number; treeExited?: boolean },
  interrupted = false,
): void {
  for (const group of allGroups(state)) {
    for (const admission of group.singleUnit?.admissions ?? []) {
      const attempt = group.attempts.find((item) => item.seq === admission.attemptSeq);
      if (!attempt || attempt.status !== 'running' || attempt.reason !== null)
        admission.revoked = true;
      // A durable intent without a spawn claim cannot have launched a child. Once
      // claimed, recovery deliberately keeps the fence: the crash outcome is unknown.
      if (
        interrupted &&
        !admission.spawned &&
        !(admission.escalation && attempt?.status === 'running' && !admission.revoked)
      ) {
        admission.revoked = true;
        admission.exited = true;
      }
      if (
        exited?.group === group.slug &&
        exited.seq === admission.attemptSeq &&
        (exited.treeExited === true || !admission.spawned)
      ) {
        admission.exited = true;
        admission.revoked = true;
      }
    }
  }
}

export function claimUnitSpawn(state: RunState, scope: UnitScope, now: number): void {
  const group = findGroup(state, scope.groupId);
  const attempt = group?.attempts.find((item) => item.seq === scope.attemptSeq);
  const owner = group?.singleUnit?.admissions.at(-1);
  const expected = group && attempt ? singleUnitScope(state, group, attempt) : undefined;
  if (
    !group ||
    !attempt ||
    !owner ||
    !expected ||
    owner.attemptSeq !== attempt.seq ||
    owner.revoked ||
    owner.exited ||
    owner.spawned ||
    (attempt.input.review?.progressRecovery &&
      (state.run.hold !== null || group.status !== 'running' || !!group.humanOnly)) ||
    attempt.status !== 'running' ||
    attempt.reason !== null ||
    !sameUnitScope(expected, scope)
  )
    throw rejected('singleUnit spawn is stale or already claimed');
  const reason = escalationClaimProblem(state, group, attempt, owner, now);
  if (reason) throw rejected(`unit escalation: ${reason}`);
  owner.spawned = true;
}

/** Loss of a private session before spawn changes generation, not the accepted unit or wallet. */
export function refreshUnitPreparation(state: RunState, slug: string, seq: number): void {
  const group = findGroup(state, slug);
  const attempt = group?.attempts.find((item) => item.seq === seq);
  const owner = group?.singleUnit?.admissions.at(-1);
  if (!group || !attempt || !owner || owner.attemptSeq !== seq || owner.spawned || owner.revoked)
    return;
  owner.generation = attempt.generation;
  refreshUnitInput(state, group, attempt);
}

/** Absolute measurements may be replayed even after retirement; worker tokens cannot send them. */
export function accountUnitElapsed(state: RunState, scope: UnitScope, elapsedMs: number): void {
  const group = findGroup(state, scope.groupId);
  const attempt = group?.attempts.find((item) => item.seq === scope.attemptSeq);
  const expected = group && attempt ? singleUnitScope(state, group, attempt) : undefined;
  const unit = group?.singleUnit;
  const admission = unit?.admissions.find((item) => item.admissionId === scope.admissionId);
  if (
    !expected ||
    !sameUnitScope(expected, scope) ||
    !unit ||
    !admission ||
    !Number.isSafeInteger(elapsedMs) ||
    elapsedMs < 0
  )
    throw rejected('singleUnit elapsed observation has invalid scope or elapsedMs');
  const delta = Math.max(0, elapsedMs - admission.elapsedMs);
  if (!Number.isSafeInteger(unit.spentMs + delta)) throw rejected('singleUnit spentMs overflow');
  admission.elapsedMs = Math.max(admission.elapsedMs, elapsedMs);
  unit.spentMs += delta;
}
