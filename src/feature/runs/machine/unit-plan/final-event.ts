import { findGroup } from '../../types/index.ts';
import type { Ctx, Event } from '../events.ts';
import { finishFinal } from './revision.ts';

export function finishFinalEvent(m: Ctx, event: Extract<Event, { kind: 'unit_final_finished' }>) {
  const group = findGroup(m.state, event.group);
  if (event.finalAttempt !== undefined && event.finalAttempt !== group?.unitPlan?.final?.attempt)
    return;
  finishFinal(m, event.group, event.seq, event.receiptIds, event.elapsedMs, event.problem);
}
