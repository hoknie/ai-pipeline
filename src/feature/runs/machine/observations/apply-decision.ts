import {
  findGroup,
  freshPending,
  limitHolds,
  stepsOf,
  type Attempt,
  type Group,
  type RunState,
} from '../../types/index.ts';
import type { StoredProgressDecision } from '../../types/observations/stored-decision.ts';
import { recoveryDescriptor, unitDescriptor } from '../../types/unit-plan/current.ts';
import type { Event, Ctx } from '../events.ts';
import { continuationBudget, stopContinuation, unitExitPending } from '../unit/budget.ts';
import { recoveryAdmission } from '../review/cycle.ts';
import { revokeContinuationIntent } from '../unit/continuation.ts';
import { acceptedReviewOwner, decideImplementationProgress } from './decision.ts';
import { attachEscalation, selectEscalation } from '../unit/escalation.ts';

function implementationOwner(state: RunState, group: Group, source: Attempt) {
  return source.input.review?.role === 'review'
    ? acceptedReviewOwner(state, group, source)
    : source;
}

/** Capture the canonical edge before the handler. A replay of an older receipt
 * must not replace the latest decision, even in observe mode. */
export function decisionEdge(state: RunState, event: Event) {
  const mode = state.run.implementationProgress?.mode;
  if (!mode || mode === 'off') return;
  if (event.kind === 'verification_finished') {
    const receipt = state.verificationReceipts?.find((r) => r.id === event.id);
    if (receipt && !receipt.completion)
      return { group: receipt.groupId, seq: receipt.attemptSeq, receipt: receipt.id };
  } else if (
    event.kind === 'attempt_exited' ||
    event.kind === 'timed_out' ||
    event.kind === 'commit_succeeded' ||
    event.kind === 'unit_writer_exited'
  ) {
    const group = event.kind === 'unit_writer_exited' ? event.scope.groupId : event.group;
    const seq = event.kind === 'unit_writer_exited' ? event.scope.attemptSeq : event.seq;
    const a = findGroup(state, group)?.attempts.at(-1);
    if (
      a?.seq === seq &&
      (event.kind === 'commit_succeeded'
        ? a.report?.handoff === 'committing'
        : a.status === 'running')
    )
      return { group, seq };
  }
}

export function applyProgressDecision(m: Ctx, edge: ReturnType<typeof decisionEdge>): void {
  if (!edge) return;
  const group = findGroup(m.state, edge.group);
  const a = group?.attempts.at(-1);
  if (
    !group ||
    !a ||
    a.seq !== edge.seq ||
    a.progressDecision?.escalation ||
    (!edge.receipt && a.status === 'running')
  )
    return;
  const result = decideImplementationProgress(m.state, group, a, edge.receipt);
  if (!result || a.progressDecision?.id === result.id) return;
  const mode = m.state.run.implementationProgress!.mode;
  if (mode === 'off') return;
  const reviewer = a.input.review!.reviewerStep;
  const steps = stepsOf(m.state.run, group);
  const max = steps.find((s) => s.id === reviewer)?.onReject?.maxRounds ?? 0;
  const rounds = group.rejections[reviewer] ?? 0;
  const budget = {
    ...continuationBudget(m.state, group, m.now),
    roundsRemaining: Math.max(0, max - rounds),
  };
  const d: StoredProgressDecision = {
    ...result,
    mode,
    disposition: mode === 'observe' ? 'observed' : 'unchanged',
    budget,
  };
  a.progressDecision = d;
  if (mode !== 'enforce' || result.action !== 'recovery') return;
  attachEscalation(m.state, a, d);
  if (
    group.pending?.recoveryFor ||
    group.humanOnly ||
    m.state.run.hold ||
    group.status !== 'running' ||
    a.status !== 'running' ||
    a.reason ||
    a.report ||
    !a.input.singleUnit
  ) {
    d.disposition = 'suppressed';
    budget.reason = 'existing_route';
    return;
  }
  const recovery = recoveryAdmission(group, steps, reviewer, rounds + 1);
  a.status = 'cancelled';
  a.finishedAt = m.now;
  m.effects.push({ kind: 'stop_attempt', run: m.state.run.id, group: group.slug, seq: a.seq });
  const knownDenial =
    group.singleUnit?.continuation?.stopReason ??
    continuationBudget(m.state, group, m.now, true).reason ??
    selectEscalation(m.state, group, d, limitHolds([m.state], m.now), true);
  if (typeof recovery === 'string' || knownDenial) {
    const reason = typeof recovery === 'string' ? recovery : knownDenial!;
    d.disposition = 'human_only';
    budget.reason = reason;
    budget.reserveMs = 0;
    stopContinuation(group, reason);
    return;
  }
  d.disposition = 'awaiting_exit';
  group.status = 'queued';
  group.pending = {
    ...freshPending(d.escalation ? a.stepIndex : recovery),
    recoveryFor: reviewer,
    progressRecovery: { sourceSeq: a.seq, decisionId: d.id },
    feedback: `${d.reason}\nEvidence: ${d.refs.join(', ')}`,
  };
}

export function revokeAutomaticIntents(m: Ctx, group: Group): boolean {
  revokeContinuationIntent(group);
  const active = group.attempts.at(-1);
  const stopping =
    active?.status === 'running' && !active.report && active.input.review?.progressRecovery;
  const marker = group.pending?.progressRecovery ?? stopping;
  if (!marker) return false;
  const source = group.attempts.find((a) => a.seq === marker.sourceSeq);
  if (!source || source.progressDecision?.id !== marker.decisionId) return false;
  if (stopping && active) {
    active.status = 'cancelled';
    active.finishedAt = m.now;
    m.effects.push({
      kind: 'stop_attempt',
      run: m.state.run.id,
      group: group.slug,
      seq: active.seq,
    });
  }
  source.progressDecision.disposition = 'suppressed';
  if (source.progressDecision.budget) source.progressDecision.budget.reason = 'user_control';
  group.pending = freshPending(
    implementationOwner(m.state, group, source)?.stepIndex ?? source.stepIndex,
  );
  group.status = 'failed';
  group.reason = 'Progress recovery revoked; retry explicitly to continue implementation.';
  return true;
}

/** Scheduler rechecks the original assignment and remaining time after physical
 * exit and provider/capacity waits, immediately before reserving the attempt. */
export function checkProgressRecovery(
  state: RunState,
  group: Group,
  now: number,
  holds: Map<string, number>,
): void {
  const last = group.attempts.at(-1);
  if (
    last?.input.review?.progressRecovery &&
    last.input.review.role === 'recovery' &&
    group.pending?.stepIndex === last.stepIndex &&
    !group.pending.progressRecovery
  ) {
    stopContinuation(group, 'recovery_used');
    return;
  }
  const marker = group.pending?.progressRecovery;
  if (unitExitPending(state, group)) return;
  if (!marker) {
    if (recoveryDescriptor(state, group)) {
      const reason =
        group.singleUnit?.continuation?.stopReason ?? continuationBudget(state, group, now).reason;
      if (reason) stopContinuation(group, reason);
    }
    return;
  }
  const source = group.attempts.at(-1);
  const decision = source?.progressDecision;
  const owner = source && implementationOwner(state, group, source);
  const scope = owner?.input.singleUnit;
  const unit = group.singleUnit;
  const current = unitDescriptor(state, group);
  const reviewer = group.pending!.recoveryFor!;
  const reject = stepsOf(state.run, group).find((s) => s.id === reviewer)?.onReject;
  const budget = continuationBudget(state, group, now);
  const reason =
    !decision ||
    decision.id !== marker.decisionId ||
    !!group.humanOnly ||
    (state.run.unitEscalation && (!decision.escalation || !!decision.escalation.admissionId)) ||
    source?.seq !== marker.sourceSeq ||
    decision.disposition !== 'awaiting_exit' ||
    !scope ||
    !unit ||
    !current ||
    current.planRevision !== scope.planRevision ||
    current.unitRevision !== scope.unitRevision ||
    current.inputRev !== scope.inputRev ||
    current.unitId !== scope.unitId ||
    scope.planRevision !== unit.planRevision ||
    scope.unitRevision !== unit.unitRevision ||
    scope.inputRev !== unit.inputRev ||
    scope.unitId !== unit.unitId ||
    scope.generation !== owner?.generation
      ? 'obsolete_recovery'
      : !reject ||
          (group.rejections[reviewer] ?? 0) + (source.input.review?.role === 'review' ? 0 : 1) >
            reject.maxRounds
        ? 'max_rounds'
        : (unit.continuation?.stopReason ??
          budget.reason ??
          selectEscalation(state, group, decision, holds));
  if (!reason) return;
  if (decision) {
    decision.disposition = 'human_only';
    decision.budget = {
      reserveMs: 0,
      reason,
      roundsRemaining: decision.budget?.roundsRemaining ?? 0,
    };
  }
  if (owner) group.pending = freshPending(owner.stepIndex);
  stopContinuation(group, reason);
}

export function markProgressAdmission(group: Group, attempt: Attempt, reserveMs: number): void {
  const marker = attempt.input.review?.progressRecovery;
  if (!marker) return;
  const d = group.attempts.find((a) => a.seq === marker.sourceSeq)?.progressDecision;
  if (!d || d.id !== marker.decisionId) return;
  d.budget = { reserveMs, reason: null, roundsRemaining: d.budget?.roundsRemaining ?? 0 };
  d.disposition = 'recovery';
}
