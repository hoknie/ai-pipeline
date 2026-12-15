import {
  allGroups,
  type Attempt,
  type FailReason,
  type Group,
  type RunState,
} from '../../types/index.ts';
import { rejected } from '../../../../platform/errors/index.ts';
import type { Usage } from '../../../agents/types/index.ts';
import type { Ctx } from '../events.ts';
import { failGroup, restorePending } from '../steps.ts';
import {
  checkContinuationBudget,
  continuationApplies,
  continuationBudget,
  stopContinuation,
} from './budget.ts';

/** Explicit retry shares the automatic fence and wallet; it cannot buy a new quota. */
export function assertUnitRetry(
  m: Ctx,
  group: Group,
  continueImplementation = false,
  attemptSeq?: number,
  checkBudget = true,
): boolean {
  const intentSeq = group.singleUnit?.continuation?.intentSeq;
  const continuing = intentSeq !== undefined && intentSeq === group.attempts.at(-1)?.seq;
  if (
    continueImplementation &&
    (attemptSeq === undefined ||
      attemptSeq !== intentSeq ||
      !continuationApplies(m.state, group) ||
      !continuing ||
      group.status !== 'failed' ||
      m.state.run.hold !== null ||
      group.singleUnit?.continuation?.reason !== 'ready_to_continue')
  )
    throw rejected('implementation continuation is no longer available');
  if (continuationApplies(m.state, group)) {
    if (group.singleUnit?.continuation?.stopReason)
      throw rejected(
        `implementation continuation budget: ${group.singleUnit.continuation.stopReason}`,
      );
    if (group.singleUnit?.admissions.some((item) => !item.exited))
      throw rejected('singleUnit previous writer exit is unknown');
    if (group.singleUnit?.admissions.some((item) => item.spawned && !item.runtimeExited))
      throw rejected('singleUnit previous runtime exit telemetry is pending');
    const budget = continuationBudget(m.state, group, m.now);
    if (checkBudget && budget.reason !== null)
      throw rejected(`implementation continuation budget: ${budget.reason}`);
  }
  return continueImplementation && continuing;
}

/** A current Continue may expire while idle; save the sticky stop instead of rejecting the save. */
export function stopExpiredUnitContinuation(m: Ctx, group: Group, attemptSeq?: number): boolean {
  // Identity and physical-exit guards still reject without changing the snapshot.
  assertUnitRetry(m, group, true, attemptSeq, false);
  return !checkContinuationBudget(m.state, group, m.now);
}

export function requestUnitContinuation(
  m: Ctx,
  group: Group,
  seq: number,
  reason: 'timeout' | 'network' | 'interrupted' = 'timeout',
): void {
  const attempt = group.attempts.find((item) => item.seq === seq);
  if (
    !attempt ||
    m.state.run.hold !== null ||
    group.status === 'cancelled' ||
    !continuationApplies(m.state, group, attempt.stepId) ||
    attempt.report !== null
  )
    return;
  const wallet = group.singleUnit?.continuation;
  if (!wallet) return;
  if (wallet.stopReason) {
    stopContinuation(group, wallet.stopReason);
    return;
  }
  if (group.singleUnit?.admissions.find((item) => item.attemptSeq === seq)?.sessionMismatch) {
    stopContinuation(group, 'session_mismatch');
    return;
  }
  wallet.intentSeq = seq;
  wallet.reason = reason;
}

/** Recoverable transport/daemon interruptions are not provider failover decisions. */
export function recoverableUnitFailure(
  m: Ctx,
  group: Group,
  attempt: Attempt,
  failure: FailReason,
): boolean {
  if (
    !continuationApplies(m.state, group, attempt.stepId) ||
    (failure.kind !== 'network' && failure.kind !== 'interrupted')
  )
    return false;
  failGroup(m, group, failure);
  requestUnitContinuation(m, group, attempt.seq, failure.kind);
  return true;
}

export function revokeContinuationIntent(group: Group): void {
  if (group.singleUnit?.continuation) delete group.singleUnit.continuation.intentSeq;
}

/** Choose retry input semantics only after the control operation has passed its guards. */
export function prepareUnitRetry(state: RunState, group: Group, continuing: boolean): void {
  if (group.status === 'queued') restorePending(group);
  if (continuing && group.pending) {
    group.pending.managedResume = true;
    group.pending.keepRuntime = true;
  } else if (
    group.pending &&
    state.run.implementationContinuation &&
    group.attempts.at(-1)?.input.singleUnit
  ) {
    group.pending.resume = false;
    delete group.pending.managedResume;
    delete group.pending.keepRuntime;
  }
  revokeContinuationIntent(group);
}

/** A saved intent is not permission to skip a physical barrier or a user's hold. */
export function recoverUnitContinuations(m: Ctx): void {
  if (m.state.run.hold !== null) return;
  for (const group of allGroups(m.state)) {
    const wallet = group.singleUnit?.continuation;
    if (wallet?.intentSeq === undefined || group.status !== 'failed') continue;
    if (group.attempts.at(-1)?.seq !== wallet.intentSeq) continue;
    if (group.singleUnit!.admissions.some((item) => !item.exited)) {
      wallet.reason = 'waiting_for_writer_exit';
      continue;
    }
    if (group.singleUnit!.admissions.some((item) => item.spawned && !item.runtimeExited)) {
      wallet.reason = 'waiting_for_runtime_exit';
      continue;
    }
    if (!checkContinuationBudget(m.state, group, m.now)) continue;
    wallet.reason = 'ready_to_continue';
    if (!m.state.run.implementationContinuation?.automatic) continue;
    restorePending(group);
    if (!group.pending) continue;
    group.pending.managedResume = true;
    group.pending.keepRuntime = true;
    group.status = 'queued';
    group.reason = null;
    delete wallet.intentSeq;
  }
}

/** Persist the final CLI measurement independently of the later tree-exit proof. */
export function recordUnitRuntimeExit(
  state: RunState,
  group: Group,
  seq: number,
  usage: Usage | null,
): void {
  if (!state.run.implementationContinuation) return;
  const admission = group.singleUnit?.admissions.find((item) => item.attemptSeq === seq);
  if (!admission || admission.runtimeExited) return;
  admission.runtimeExited = true;
  admission.tokenUsageKnown = usage !== null;
  if (usage !== null) admission.finalTokens = usage.inputTokens + usage.outputTokens;
}
