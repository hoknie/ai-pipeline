import { attemptVerdict, isServiceGroup, stepsOf, type Group } from '../../types/index.ts';
import type { Ctx } from '../events.ts';
import { enqueueMerge, restorePending } from '../steps.ts';

/** A cancelled group keeps its pending question or completed delivery boundary. */
export function retryCancelled(m: Ctx, group: Group): void {
  group.reason = null;
  if (group.question !== null) {
    group.status = 'needs_human';
    return;
  }
  const last = group.attempts.at(-1);
  if (
    group.pending === null &&
    last &&
    !isServiceGroup(group) &&
    attemptVerdict(last) === 'done' &&
    last.stepIndex + 1 >= stepsOf(m.state.run, group).length
  ) {
    enqueueMerge(m, group, false);
    return;
  }
  restorePending(group);
  group.status = 'queued';
}
