import { type Group, stepsOf } from '../group.ts';
import type { RunState } from '../run.ts';

/** The pending stage can differ from the last attempt shown in the logs. */
export function activeManagedStep(state: RunState, group: Group): string | undefined {
  const managed = state.run.unitPlan?.stepId ?? state.run.singleUnit?.stepId;
  if (!managed || !state.groups.includes(group)) return undefined;
  const last = group.attempts.at(-1)?.stepId;
  const current =
    group.status === 'running' || group.status === 'merging'
      ? last
      : (stepsOf(state.run, group)[group.pending?.stepIndex ?? -1]?.id ?? last);
  return current === managed ? managed : undefined;
}
