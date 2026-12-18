import { allGroups, findGroup } from '../../types/index.ts';
import type { Ctx } from '../events.ts';
import type { ObservationStamp } from '../../types/observations/model.ts';
import type { ObservationCapabilities } from '../../../agents/types/index.ts';
import { cutObservationEpoch, emptyObservations, reduceObservation } from './reduce.ts';

export function recordObservation(
  m: Ctx,
  group: string,
  seq: number,
  stamp: ObservationStamp,
  capabilities?: ObservationCapabilities,
): void {
  if (!m.state.run.progressObservations) return;
  if (typeof stamp.epoch !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(stamp.epoch)) return;
  const attempt = findGroup(m.state, group)?.attempts.find((a) => a.seq === seq);
  if (!attempt) return;
  const o = (attempt.observations ??= emptyObservations(stamp.epoch));
  const watermark = o.epoch === stamp.epoch ? (o.watermark[stamp.fact.source] ?? 0) : 0;
  reduceObservation(o, stamp);
  if (o.epoch !== stamp.epoch || (o.watermark[stamp.fact.source] ?? 0) <= watermark) return;
  if (
    m.state.run.unitEscalation &&
    attempt.input.review?.progressRecovery &&
    stamp.fact.source === 'daemon' &&
    stamp.fact.kind === 'process' &&
    stamp.fact.boundary === 'begin'
  ) {
    o.launchedAssignment ??= { model: attempt.model, provider: attempt.provider ?? null };
  }
  if (capabilities)
    o.capabilities = {
      tools: capabilities.tools === true,
      output: capabilities.output === true,
      usage: capabilities.usage === true,
      compaction: capabilities.compaction === true,
      inference: capabilities.inference === true,
      network: capabilities.network === true,
    };
}

export function interruptObservations(m: Ctx): void {
  if (!m.state.run.progressObservations) return;
  for (const group of allGroups(m.state))
    for (const attempt of group.attempts)
      if (attempt.observations?.open.length) cutObservationEpoch(attempt.observations);
}
