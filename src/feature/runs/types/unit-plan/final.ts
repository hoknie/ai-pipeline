import type { Attempt, Group, RunState } from '../index.ts';

export function finalUnitContext(state: RunState, group: Group, attempt: Attempt): boolean {
  return Boolean(
    state.run.hold === null &&
    state.run.unitPlan?.stepId === attempt.stepId &&
    group.unitPlan &&
    group.unitPlan.cursor === group.unitPlan.units.length &&
    group.unitPlan.final?.status === 'running' &&
    group.status === 'running' &&
    attempt.status === 'finished' &&
    attempt.report?.handoff === 'accepted' &&
    !group.singleUnit?.admissions.some((a) => !a.exited || (a.spawned && !a.runtimeExited)),
  );
}
