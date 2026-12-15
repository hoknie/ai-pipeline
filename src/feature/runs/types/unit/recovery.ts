import type { RunState } from '../run.ts';

/** A saved recovery is active work until its barrier or automatic decision is resolved. */
export function hasPendingImplementationRecovery(state: RunState): boolean {
  const policy = state.run.implementationContinuation;
  if (!policy) return false;
  return state.groups.some((group) => {
    const unit = group.singleUnit;
    const recovery = unit?.continuation;
    // A control operation may revoke the intent, never the physical owner barrier.
    if (
      unit?.admissions.some(
        (admission) => !admission.exited || (admission.spawned && !admission.runtimeExited),
      )
    )
      return true;
    if (
      group.status !== 'failed' ||
      recovery?.intentSeq === undefined ||
      recovery.stopReason ||
      recovery.intentSeq !== group.attempts.at(-1)?.seq
    )
      return false;
    return (
      policy.automatic ||
      unit!.admissions.some(
        (admission) => !admission.exited || (admission.spawned && !admission.runtimeExited),
      )
    );
  });
}
