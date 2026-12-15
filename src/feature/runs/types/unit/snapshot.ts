import { findPipeline, type ResolvedConfig } from '../../../swarm-config/types/index.ts';
import type { NewRun } from '../create.ts';
import { checkedImplementationContinuation } from './continuation.ts';
import { checkedSingleUnit } from './validate.ts';

/** Capture independent opt-ins once, using the effective pipeline, never a refreshed snapshot. */
export function captureUnitPolicies(input: NewRun, config: ResolvedConfig) {
  const singleUnit = checkedSingleUnit(input.singleUnit, config, input.pipeline);
  const configured = findPipeline(config, input.pipeline)?.continuationEnvelope;
  const continuationEnvelope = structuredClone(
    input.continuationEnvelope !== undefined ? input.continuationEnvelope : (configured ?? null),
  );
  return {
    singleUnit,
    continuationEnvelope,
    implementationContinuation: checkedImplementationContinuation(
      input.implementationContinuation,
      singleUnit,
      continuationEnvelope,
    ),
  };
}
