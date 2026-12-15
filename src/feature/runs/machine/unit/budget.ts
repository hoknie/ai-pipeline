import type { Group, RunState } from '../../types/index.ts';
import { stepsOf } from '../../types/index.ts';
import { askHuman } from '../steps.ts';

/** The snapshot alone opts in; a cursor or envelope never enables this policy. */
export function continuationApplies(state: RunState, group: Group, stepId?: string): boolean {
  return Boolean(
    state.run.implementationContinuation &&
    state.run.singleUnit &&
    state.groups.includes(group) &&
    (stepId ?? stepsOf(state.run, group)[group.pending?.stepIndex ?? -1]?.id) ===
      state.run.singleUnit.stepId,
  );
}

/** Pure pre-admission calculation. A reservation survives unknown process outcomes. */
export function continuationBudget(
  state: RunState,
  group: Group,
  now: number,
): { reserveMs: number; reason: string | null } {
  const policy = state.run.implementationContinuation!;
  const unit = group.singleUnit;
  const admissions = unit?.admissions ?? [];
  const wallet = unit?.continuation;
  const continuations = wallet?.continuations ?? Math.max(0, admissions.length - 1);
  const denied = (reason: string) => ({ reserveMs: 0, reason });
  if (admissions.length > 0 && continuations >= policy.maxContinuations)
    return denied('max_continuations');
  const wall = Math.max(0, now - (wallet?.firstAdmittedAt ?? now));
  const reserved = admissions.reduce(
    (sum, admission) =>
      sum +
      (!admission.runtimeExited && (admission.spawned || !admission.exited)
        ? Math.max(0, (admission.reservedMs ?? 0) - admission.elapsedMs)
        : 0),
    0,
  );
  const spent = (unit?.spentMs ?? 0) + reserved;
  let tokens = 0;
  for (const admission of admissions) {
    // An unstarted attempt with proven no-spawn consumed no tokens. Otherwise
    // unsupported telemetry is unknown, not a fabricated zero.
    if (!admission.spawned && admission.exited) continue;
    if (
      !admission.runtimeExited ||
      !admission.tokenUsageKnown ||
      admission.finalTokens === undefined
    )
      return denied('tokens_unknown');
    tokens += admission.finalTokens;
  }
  if (tokens >= policy.unitTokens) return denied('unit_tokens');
  if (tokens >= policy.stepTokens) return denied('step_tokens');
  const windows = [
    { reason: 'attempt_timeout', value: policy.attemptTimeoutMs },
    { reason: 'unit_wall', value: policy.unitWallMs - wall },
    { reason: 'step_wall', value: policy.stepWallMs - wall },
    { reason: 'unit_agent', value: (unit?.budgetMs ?? state.run.singleUnit!.budgetMs) - spent },
    { reason: 'step_agent', value: policy.stepAgentMs - spent },
  ];
  const window = windows.reduce((left, right) => (left.value <= right.value ? left : right));
  if (window.value < policy.minAttemptMs || window.value <= 0) return denied(window.reason);
  return { reserveMs: window.value, reason: null };
}

/** Sticky human-only stop: answering, retry and restart cannot refill the wallet. */
export function stopContinuation(group: Group, reason: string): void {
  const wallet = group.singleUnit?.continuation;
  if (wallet) {
    wallet.stopReason = reason;
    wallet.reason = reason;
    delete wallet.intentSeq;
  }
  const index = group.pending?.stepIndex ?? group.attempts.at(-1)?.stepIndex ?? 0;
  askHuman(
    group,
    index,
    `Implementation continuation stopped: ${reason}. Budget is not reset by retry.`,
    null,
    'request',
  );
  group.reason = `implementation_continuation: ${reason}`;
}

export function checkContinuationBudget(state: RunState, group: Group, now: number): boolean {
  if (!continuationApplies(state, group)) return true;
  if (unitExitPending(state, group)) return false;
  const reason =
    group.singleUnit?.continuation?.stopReason ?? continuationBudget(state, group, now).reason;
  if (reason === null) return true;
  group.singleUnit ??= { ...state.run.singleUnit!, spentMs: 0, admissions: [] };
  group.singleUnit.continuation ??= { firstAdmittedAt: now, continuations: 0 };
  stopContinuation(group, reason);
  return false;
}

/** Both final telemetry and the process-tree proof precede any wallet decision. */
export function unitExitPending(state: RunState, group: Group): boolean {
  return Boolean(
    state.run.implementationContinuation &&
    group.singleUnit?.admissions.some(
      (item) => !item.exited || (item.spawned && !item.runtimeExited),
    ),
  );
}
