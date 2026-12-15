import type { Group, RunState } from '../../../../feature/runs/types/index.ts';
import type { ImplementationContinuationView } from '../../contract/responses/groups.ts';

/** Read saved policy decisions; this projection neither spends budget nor schedules recovery. */
export function implementationContinuationView(
  state: RunState,
  group: Group,
): ImplementationContinuationView | undefined {
  const policy = state.run.implementationContinuation;
  const unit = group.singleUnit;
  const recovery = unit?.continuation;
  if (policy?.v !== 1 || !state.groups.includes(group) || !unit || !recovery?.reason)
    return undefined;
  const assignment = state.run.singleUnit;
  const keys = ['stepId', 'unitId', 'planRevision', 'unitRevision', 'inputRev'] as const;
  if (!assignment || keys.some((key) => unit[key] !== assignment[key])) return undefined;
  const latest = group.attempts.at(-1);
  const interrupted =
    latest?.stepId === unit.stepId &&
    (latest.reason?.kind === 'timeout' ||
      latest.reason?.kind === 'interrupted' ||
      latest.reason?.kind === 'network')
      ? latest
      : undefined;
  // A sticky budget refusal can happen before the first admission. Historical
  // interruptions, however, must not leak into a later review or completed step.
  const budgetStop = !!recovery.stopReason && group.status === 'needs_human';
  if (!budgetStop && (!interrupted || recovery.intentSeq !== interrupted.seq)) return undefined;
  const waiting = unit.admissions.some(
    (admission) => !admission.exited || (admission.spawned && !admission.runtimeExited),
  );
  const hasIntent = interrupted !== undefined && recovery.intentSeq === interrupted.seq;
  const userStop = group.status === 'cancelled' ? 'cancelled' : state.run.hold;
  const stopped = !!recovery.stopReason || userStop !== null;
  const ready = hasIntent && group.status === 'failed' && !waiting && !stopped;
  const phase = stopped
    ? 'stopped'
    : waiting && hasIntent
      ? 'waiting_exit'
      : ready
        ? 'ready'
        : 'recovering';
  return {
    state: phase,
    ...(interrupted ? { attemptSeq: interrupted.seq } : {}),
    reason: recovery.stopReason ?? userStop ?? recovery.reason,
    automatic: policy.automatic,
    canContinue: ready && state.run.hold === null && recovery.reason === 'ready_to_continue',
  };
}
