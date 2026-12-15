import type { ObservationStamp } from '../../../types/observations/model.ts';
import type { ObservationCapabilities } from '../../../../agents/types/index.ts';
import { validAgentObservation } from '../../../../agents/types/index.ts';
import type { AttemptKey, EffectContext } from '../context.ts';
import type { RunState } from '../../../types/index.ts';

/** One queued serial job per attempt, at most 128 facts plus three loss markers.
 * Captured stamps survive queue delay; stop/control work can pass between batches. */
export function observationBuffer(
  context: Pick<EffectContext, 'serial' | 'apply'>,
  state: RunState,
  key: AttemptKey,
) {
  let pending: ObservationStamp[] = [];
  const losses = new Map<
    ObservationStamp['fact']['source'],
    { stamp: ObservationStamp; count: number }
  >();
  let scheduled = false;
  let capabilities: ObservationCapabilities | undefined;
  const flush = () => {
    if (scheduled || (!pending.length && !losses.size)) return;
    scheduled = true;
    void context
      .serial(async () => {
        const batch = pending;
        pending = [];
        for (const { stamp, count } of [...losses.values()].sort(
          (a, b) => (a.stamp.at ?? 0) - (b.stamp.at ?? 0),
        ))
          batch.push({
            ...stamp,
            fact: {
              v: 1,
              parser: 1,
              source: stamp.fact.source,
              ordinal: stamp.fact.ordinal,
              kind: 'telemetry_loss',
              boundary: 'point',
              value: count,
            },
          });
        losses.clear();
        const [stamp, ...rest] = batch;
        if (stamp)
          await context.apply(state, {
            kind: 'attempt_observation',
            group: key.group,
            seq: key.seq,
            stamp,
            batch: rest,
            ...(capabilities ? { capabilities } : {}),
          });
      })
      .catch(() => {
        /* A later ordinal marks loss; telemetry never retries execution. */
      })
      .finally(() => {
        scheduled = false;
        flush();
      });
  };
  return (stamp: ObservationStamp, available?: ObservationCapabilities) => {
    if (!validAgentObservation(stamp.fact)) return;
    if (available) capabilities = available;
    if (pending.length < 128 && !losses.has(stamp.fact.source)) pending.push(stamp);
    else
      losses.set(stamp.fact.source, {
        stamp,
        count: (losses.get(stamp.fact.source)?.count ?? 0) + 1,
      });
    flush();
  };
}
