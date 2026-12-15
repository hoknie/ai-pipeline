import type { UnitPlanState } from '../../types/unit-plan/model.ts';

/** A running gate still owns its reservation until observed completion or interruption. */
export function finalBudgetSpent(plan?: UnitPlanState): number {
  return (
    (plan?.finalSpentMs ?? 0) +
    (plan?.final?.spentMs ?? 0) +
    (plan?.final?.status === 'running' ? plan.final.reservedMs : 0)
  );
}

/** Caller must leave running status after charging, making duplicate interruptions harmless. */
export function chargeFinalReservation(plan: UnitPlanState): void {
  if (plan.final?.status === 'running') plan.final.spentMs += plan.final.reservedMs;
}
