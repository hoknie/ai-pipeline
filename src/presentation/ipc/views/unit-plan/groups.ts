import { isServiceGroup, type Group, type RunState } from '../../../../feature/runs/types/index.ts';
import type { GroupView } from '../../contract/responses/groups.ts';

/** Project display facts only; assignments, admissions and worker credentials never leave here. */
export function groupUnitPlanView(state: RunState, group: Group): GroupView['unitPlan'] {
  const policy = state.run.unitPlan;
  if (!policy || isServiceGroup(group)) return undefined;
  const plan = group.unitPlan;
  if (!plan) return { stepId: policy.stepId, state: 'waiting', cursor: 0, units: [] };
  return {
    stepId: policy.stepId,
    state: 'ready',
    revision: plan.revision.revision,
    cursor: plan.cursor,
    units: plan.units.map((unit) => ({
      unitId: unit.unitId,
      goal: plan.revision.units.find((entry) => entry.id === unit.unitId)?.goal ?? unit.unitId,
      criteria: [...unit.criteria],
      status: unit.status,
      ...(unit.reason ? { reason: unit.reason } : {}),
    })),
  };
}
