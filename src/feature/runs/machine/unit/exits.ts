import type { Group } from '../../types/index.ts';
import type { AttemptExit } from '../../types/unit/exit.ts';

/** A CLI outcome is durable, but cannot hand off a worktree still owned by its tree. */
export function deferUnitExit(group: Group, seq: number, exit: AttemptExit): boolean {
  const admission = group.singleUnit?.admissions.find((item) => item.attemptSeq === seq);
  if (admission?.spawned && !admission.exited && exit.writerTreeExited !== true) {
    admission.revoked = true;
    admission.pendingExit ??= exit;
    return true;
  }
  if (admission) delete admission.pendingExit;
  return false;
}
