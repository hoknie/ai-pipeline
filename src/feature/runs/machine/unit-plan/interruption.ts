import type { Group } from '../../types/index.ts';
import type { Ctx } from '../events.ts';
import { failGroup } from '../steps.ts';
import { chargeFinalReservation } from './final-budget.ts';

/** A lost physical final check consumes its reservation and cannot be silently resumed. */
export function interruptFinalGate(m: Ctx, group: Group): void {
  if (group.unitPlan?.final?.status !== 'running') return;
  chargeFinalReservation(group.unitPlan);
  group.unitPlan.final.status = 'failed';
  group.unitPlan.final.reason =
    'Final gate interrupted; physical check cleanup is required before retry';
  failGroup(m, group, { kind: 'interrupted' });
}
