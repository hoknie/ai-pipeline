import { rejected } from '../../../../platform/errors/index.ts';
import {
  attemptSeed,
  sameUnitScope,
  type Attempt,
  type Group,
  type Pending,
  type RunState,
} from '../../types/index.ts';
import type { StoredProgressDecision } from '../../types/observations/stored-decision.ts';
import { heldUntil } from '../../types/chains/chain-select.ts';
import type { UnitAdmission } from '../../types/unit/model.ts';
import {
  resolveUnitEscalation,
  type EscalationAssignment,
} from '../../types/unit/resolve-escalation.ts';
import { unitDescriptor } from '../../types/unit-plan/current.ts';
import type { Ctx } from '../events.ts';
import { continuationBudget, stopContinuation } from './budget.ts';

export function attachEscalation(
  state: RunState,
  owner: Attempt,
  decision: StoredProgressDecision,
) {
  if (!state.run.unitEscalation || !owner.input.singleUnit) return false;
  decision.escalation = {
    scope: { ...owner.input.singleUnit },
    baseSpecialist: owner.specialist,
    requestedProvider: state.run.provider,
    requestedModel: null,
  };
  return true;
}

function sourceDecision(group: Group, marker: Pending['progressRecovery']) {
  const source = marker && group.attempts.find((a) => a.seq === marker.sourceSeq)?.progressDecision;
  return source?.id === marker?.decisionId ? source : undefined;
}

/** Select once from the creation-time order. Rechecks may refuse, never silently substitute. */
export function selectEscalation(
  state: RunState,
  group: Group,
  d: StoredProgressDecision,
  holds: Map<string, number>,
  probe = false,
) {
  const policy = state.run.unitEscalation;
  const grant = d.escalation;
  if (!policy || !grant) return null;
  const used = (group.singleUnit?.admissions ?? []).filter((a) => a.escalation);
  if (used.length >= policy.maxPerStep) return 'max_escalations_step';
  const local = used.filter((a) => a.assignment?.unitId === grant.scope.unitId);
  if (local.length >= policy.maxPerUnit) return 'max_escalations_unit';
  const source = group.attempts.find((a) => a.seq === grant.scope.attemptSeq);
  if (!source || !sameUnitScope(grant.scope, source.input.singleUnit)) return 'obsolete_recovery';
  let reason = 'unit_escalation_no_candidate';
  let chosen: { index: number; route: EscalationAssignment } | undefined;
  for (const index of policy.candidates.keys()) {
    if (
      (grant.candidateIndex !== undefined && index !== grant.candidateIndex) ||
      local.some((a) => a.escalation?.candidateIndex === index)
    )
      continue;
    const route = resolveUnitEscalation(state.run, index, state.run.config, {
      attempts: group.attempts,
      stepIndex: source.stepIndex,
      sourceRuntime: source.runtime,
      seed: attemptSeed(
        state.run.id,
        group.slug,
        source.stepId,
        (group.attempts.at(-1)?.seq ?? 0) + 1,
      ),
      exact: grant.route,
      holds,
    });
    if ('reason' in route) {
      reason = route.reason;
      continue;
    }
    if (probe) return null;
    // A chain can return a held item for waiting; direct specialists don't check holds at all.
    // Compare their bound routes alike before pinning the decision, not after admission.
    if (heldUntil(holds, route.choice.runtime, route.choice.provider) === undefined) {
      chosen = { index, route };
      break;
    }
    chosen ??= { index, route };
  }
  if (!chosen) return reason;
  const { index, route } = chosen;
  grant.specialist = route.specialist.slug;
  grant.candidateIndex = index;
  grant.route = route.choice;
  grant.authority ??= {
    permissions: route.specialist.permissions,
    allowCommands: [...route.specialist.allowCommands],
  };
  grant.requestedProvider = route.choice.provider ?? state.run.provider;
  grant.requestedModel = route.choice.model;
  return null;
}

export function reserveEscalation(state: RunState, group: Group, attempt: Attempt, id: string) {
  const marker = attempt.input.review?.progressRecovery;
  if (!state.run.unitEscalation || !marker) return;
  const d = sourceDecision(group, marker);
  const grant = d?.escalation;
  if (
    !d ||
    !grant ||
    d.disposition !== 'awaiting_exit' ||
    grant.admissionId ||
    grant.candidateIndex === undefined ||
    grant.specialist !== attempt.specialist ||
    attempt.resumeSession ||
    attempt.input.review?.role !== 'implementation'
  )
    throw rejected('stale escalation reservation');
  grant.admissionId = id;
  grant.requestedModel = attempt.model;
  grant.requestedProvider = attempt.provider ?? state.run.provider;
  return { ...marker, candidateIndex: grant.candidateIndex };
}

/** Recheck the saved intent, scope and remaining paid window without counting its own reserve twice. */
export function escalationClaimProblem(
  state: RunState,
  group: Group,
  attempt: Attempt,
  owner: UnitAdmission,
  now: number,
): string | null {
  if (!owner.escalation && !(state.run.unitEscalation && attempt.input.review?.progressRecovery))
    return null;
  const d = sourceDecision(group, attempt.input.review?.progressRecovery);
  const grant = d?.escalation;
  const current = unitDescriptor(state, group);
  const unit = group.singleUnit;
  const policy = state.run.implementationContinuation;
  if (
    !owner.escalation ||
    !grant ||
    !current ||
    !unit?.continuation ||
    !policy ||
    !state.run.unitEscalation ||
    state.run.hold ||
    group.humanOnly ||
    group.status !== 'running' ||
    d?.disposition !== 'recovery' ||
    grant.admissionId !== owner.admissionId ||
    grant.specialist !== attempt.specialist ||
    grant.candidateIndex !== owner.escalation.candidateIndex ||
    !sameUnitScope(
      grant.scope,
      group.attempts.find((a) => a.seq === grant.scope.attemptSeq)?.input.singleUnit,
    ) ||
    grant.scope.unitId !== current.unitId ||
    grant.scope.stepId !== current.stepId ||
    grant.scope.inputRev !== current.inputRev ||
    grant.scope.unitRevision !== current.unitRevision ||
    grant.scope.planRevision !== current.planRevision ||
    attempt.resumeSession ||
    unit.admissions.at(-1) !== owner ||
    unit.admissions.slice(0, -1).some((a) => !a.exited || (a.spawned && !a.runtimeExited))
  )
    return 'obsolete_recovery';
  if (unit.continuation.stopReason) return unit.continuation.stopReason;
  if (!grant.route) return 'obsolete_recovery';
  const route = resolveUnitEscalation(
    state.run,
    owner.escalation.candidateIndex,
    state.run.config,
    { exact: grant.route },
  );
  if ('reason' in route) return route.reason;
  if (
    route.choice.runtime !== attempt.runtime ||
    route.choice.model !== attempt.model ||
    route.choice.provider !== attempt.provider ||
    route.choice.variant !== attempt.variant ||
    route.choice.reasoningEffort !== attempt.reasoningEffort
  )
    return 'obsolete_recovery';
  const deadline = owner.deadlineAt;
  if (!deadline || deadline <= now || deadline - now < policy.minAttemptMs)
    return 'attempt_timeout';
  const prior = {
    ...group,
    singleUnit: {
      ...unit,
      admissions: unit.admissions.slice(0, -1),
      continuation: { ...unit.continuation, continuations: unit.continuation.continuations - 1 },
    },
  };
  const budget = continuationBudget(state, prior, now);
  return budget.reason ?? (budget.reserveMs < deadline - now ? 'reservation_changed' : null);
}

function markStopped(decision: StoredProgressDecision, reason: string) {
  decision.disposition = 'human_only';
  if (decision.budget) decision.budget.reason = reason;
}

export function stopEscalation(group: Group, attempt: Attempt, reason: string) {
  const decision = sourceDecision(group, attempt.input.review?.progressRecovery);
  if (decision?.escalation) markStopped(decision, reason);
  else stopPendingEscalation(group, reason, attempt.seq);
  stopContinuation(group, reason);
}

/** Stop the unissued handoff, optionally only for the writer whose exit supplied evidence. */
export function stopPendingEscalation(group: Group, reason: string, writerSeq?: number): boolean {
  if (group.status !== 'queued') return false;
  const decision = sourceDecision(group, group.pending?.progressRecovery);
  const grant = decision?.escalation;
  if (
    !decision ||
    decision.disposition !== 'awaiting_exit' ||
    !grant ||
    grant.admissionId ||
    (writerSeq !== undefined && writerSeq !== grant.scope.attemptSeq)
  )
    return false;
  markStopped(decision, reason);
  if (decision.budget) decision.budget.reserveMs = 0;
  return true;
}

/** Startup cannot infer tree/CLI exit from the absence of the old daemon's callback. */
export function recoverEscalationHandoff(group: Group): void {
  if (
    group.singleUnit?.admissions.some((a) => a.spawned && (!a.exited || !a.runtimeExited)) &&
    stopPendingEscalation(group, 'source_exit_unknown')
  ) {
    stopContinuation(group, 'source_exit_unknown');
  }
}

/** Only an unclaimed durable intent can be reissued after a crash, under the very same lease. */
export function recoverEscalation(m: Ctx, group: Group, attempt: Attempt): boolean {
  const owner = group.singleUnit?.admissions.at(-1);
  if (!owner?.escalation || owner.attemptSeq !== attempt.seq) return false;
  const reason = owner.spawned
    ? 'escalation_start_unknown'
    : owner.revoked || owner.exited || attempt.reason || attempt.report
      ? 'obsolete_recovery'
      : escalationClaimProblem(m.state, group, attempt, owner, m.now);
  if (!reason) {
    attempt.awaitingExit = true;
    m.effects.push({
      kind: 'start_attempt',
      run: m.state.run.id,
      group: group.slug,
      seq: attempt.seq,
    });
  } else {
    attempt.status = 'failed';
    attempt.reason = { kind: 'interrupted' };
    attempt.finishedAt = m.now;
    stopEscalation(group, attempt, reason);
  }
  return true;
}
