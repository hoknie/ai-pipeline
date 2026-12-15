import type { Group, RunState } from '../index.ts';
import type { SingleUnitDescriptor } from '../unit/model.ts';

/** Snapshot is never rewritten when the group advances. */
export function unitDescriptor(state: RunState, group: Group): SingleUnitDescriptor | undefined {
  if (!state.run.unitPlan) return state.run.singleUnit ?? undefined;
  const plan = group.unitPlan;
  const unit = plan?.revision.units[plan.cursor];
  if (!plan || !unit) return undefined;
  return {
    v: 1,
    stepId: state.run.unitPlan.stepId,
    unitId: unit.id,
    planRevision: plan.revision.revision,
    unitRevision: unit.unitRevision,
    inputRev: `unit-plan:v1:${plan.history.length}:${plan.cursor}:${group.decisions.length}`,
    budgetMs: state.run.implementationContinuation!.stepAgentMs,
  };
}

export function planWaiting(state: RunState, group: Group): boolean {
  const step = state.run.unitPlan?.stepId;
  return Boolean(
    step &&
    !unitDescriptor(state, group) &&
    group.pending &&
    state.run.config.pipelines.find((p) => p.id === state.run.pipeline)?.steps[
      group.pending.stepIndex
    ]?.id === step,
  );
}
