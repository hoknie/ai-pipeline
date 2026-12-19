import { rejected } from '../../../../platform/errors/index.ts';
import type { Ctx, Event } from '../events.ts';
import { groupOf } from '../steps.ts';
import { assertUnitRetry } from '../unit/continuation.ts';
import { refreshSpecialists } from '../../../agents/types/index.ts';
import { startFinal } from './revision.ts';

/** Final retries use control fences before reserving; a held run waits without spending. */
export function retryUnitFinal(m: Ctx, event: Extract<Event, { kind: 'retry' }>): boolean {
  const group = groupOf(m, event.group);
  if (group.unitPlan?.final?.status !== 'failed') return false;
  if (!['failed', 'cancelled'].includes(group.status))
    throw rejected('unitPlan final retry needs failed or cancelled');
  assertUnitRetry(m, group, event.continueImplementation, event.attemptSeq, false);
  if (event.hold !== undefined) m.state.run.hold = event.hold;
  startFinal(m, group, group.attempts.at(-1)!);
  if (event.specialists) {
    const changes = refreshSpecialists(m.state.run.config, event.specialists);
    group.warnings.push(`config refreshed: ${changes.length ? changes.join('; ') : 'no changes'}`);
  }
  return true;
}
