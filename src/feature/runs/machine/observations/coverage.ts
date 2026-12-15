import type { AgentObservation } from '../../../agents/types/index.ts';
import type { AttemptObservations } from '../../types/observations/model.ts';

/** Fixed source vocabulary and bounded missing ranges, never adapter-owned keys. */
export function sourceCoverage(o: AttemptObservations, source: AgentObservation['source']) {
  const sources = (o.sources ??= {});
  return (sources[source] ??= {
    parser: 1,
    coverage: 'observed',
    gaps: 0,
    dropped: 0,
    missingOrdinals: [],
    omittedRanges: 0,
  });
}

export function sourceGap(
  o: AttemptObservations,
  source: AgentObservation['source'],
  range?: { first: number; last: number },
) {
  const coverage = sourceCoverage(o, source);
  coverage.coverage = 'partial';
  coverage.gaps++;
  if (!range) return;
  if (coverage.missingOrdinals.length < 16)
    coverage.missingOrdinals.push({ epoch: o.epoch, ...range });
  else coverage.omittedRanges++;
}
