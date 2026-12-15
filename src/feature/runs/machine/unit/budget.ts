import type { Group, RunState } from '../../types/index.ts';
import type { UnitAdmission } from '../../types/unit/model.ts';
import { stepsOf } from '../../types/index.ts';
import { askHuman } from '../steps.ts';
import { recoveryDescriptor, unitDescriptor } from '../../types/unit-plan/current.ts';
import { finalBudgetSpent } from '../unit-plan/final-budget.ts';

/** The snapshot alone opts in; a cursor or envelope never enables this policy. */
export function continuationApplies(state: RunState, group: Group, stepId?: string): boolean {
  return Boolean(
    state.run.implementationContinuation &&
    (state.run.singleUnit || state.run.unitPlan) &&
    state.groups.includes(group) &&
    (stepId ??
      stepsOf(state.run, group)[group.pending?.stepIndex ?? -1]?.id ??
      group.attempts.at(-1)?.stepId) ===
      (state.run.singleUnit?.stepId ?? state.run.unitPlan?.stepId),
  );
}

/** Pure pre-admission calculation. A reservation survives unknown process outcomes. */
export function continuationBudget(
  state: RunState,
  group: Group,
  now: number,
  confirmedOnly = false,
): { reserveMs: number; reason: string | null } {
  const policy = state.run.implementationContinuation!;
  const unit = group.singleUnit;
  const allAdmissions = unit?.admissions ?? [];
  const descriptor =
    unitDescriptor(state, group) ??
    (group.pending?.recoveryFor ? recoveryDescriptor(state, group) : undefined);
  const admissions = state.run.unitPlan
    ? allAdmissions.filter(
        (a) =>
          a.assignment?.unitId === descriptor?.unitId &&
          a.assignment?.planRevision === descriptor?.planRevision,
      )
    : allAdmissions;
  const wallet =
    !state.run.unitPlan ||
    (unit?.unitId === descriptor?.unitId && unit?.planRevision === descriptor?.planRevision)
      ? unit?.continuation
      : undefined;
  const continuations = wallet?.continuations ?? Math.max(0, admissions.length - 1);
  const denied = (reason: string) => ({ reserveMs: 0, reason });
  if (admissions.length > 0 && continuations >= policy.maxContinuations)
    return denied('max_continuations');
  const wall = Math.max(0, now - (wallet?.firstAdmittedAt ?? now));
  const reserved = confirmedOnly ? 0 : unusedReservations(admissions);
  const spent =
    (state.run.unitPlan
      ? admissions.reduce((sum, a) => sum + a.elapsedMs, 0)
      : (unit?.spentMs ?? 0)) + reserved;
  const stepSpent = (unit?.spentMs ?? 0) + reserved + finalBudgetSpent(group.unitPlan);
  const stepWall = Math.max(
    0,
    now -
      (allAdmissions.length
        ? (group.attempts.find((a) => a.seq === allAdmissions[0]!.attemptSeq)?.startedAt ?? now)
        : now),
  );
  let tokens = 0;
  for (const admission of admissions) {
    // An unstarted attempt with proven no-spawn consumed no tokens. Otherwise
    // unsupported telemetry is unknown, not a fabricated zero.
    if (!admission.spawned && admission.exited) continue;
    if (confirmedOnly && !admission.runtimeExited) continue;
    if (
      !admission.runtimeExited ||
      !admission.tokenUsageKnown ||
      admission.finalTokens === undefined
    )
      return denied('tokens_unknown');
    tokens += admission.finalTokens;
  }
  if (tokens >= policy.unitTokens) return denied('unit_tokens');
  const stepTokens = allAdmissions.reduce((sum, a) => sum + (a.finalTokens ?? 0), 0);
  if (
    allAdmissions.some((a) => a.spawned && (a.runtimeExited ? !a.tokenUsageKnown : !confirmedOnly))
  )
    return denied('tokens_unknown');
  if (stepTokens >= policy.stepTokens) return denied('step_tokens');
  const windows = [
    { reason: 'attempt_timeout', value: policy.attemptTimeoutMs },
    { reason: 'unit_wall', value: policy.unitWallMs - wall },
    { reason: 'step_wall', value: policy.stepWallMs - stepWall },
    {
      reason: 'unit_agent',
      value: (descriptor?.budgetMs ?? 0) - spent,
    },
    {
      reason: 'step_agent',
      value: policy.stepAgentMs - stepSpent,
    },
  ];
  const window = windows.reduce((left, right) => (left.value <= right.value ? left : right));
  if (window.value < policy.minAttemptMs || window.value <= 0) return denied(window.reason);
  return { reserveMs: window.value, reason: null };
}

function unusedReservations(admissions: UnitAdmission[]): number {
  return admissions.reduce(
    (sum, a) =>
      sum +
      (!a.runtimeExited && (a.spawned || !a.exited)
        ? Math.max(0, (a.reservedMs ?? 0) - a.elapsedMs)
        : 0),
    0,
  );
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
  const current = unitDescriptor(state, group);
  const same =
    !state.run.unitPlan ||
    (current?.unitId === group.singleUnit?.unitId &&
      current?.planRevision === group.singleUnit?.planRevision);
  const reason =
    (same ? group.singleUnit?.continuation?.stopReason : undefined) ??
    continuationBudget(state, group, now).reason;
  if (reason === null) return true;
  const descriptor = unitDescriptor(state, group);
  if (!descriptor) return false;
  group.singleUnit ??= { ...descriptor, spentMs: 0, admissions: [] };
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
