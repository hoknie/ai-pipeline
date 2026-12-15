import { findPipeline, type ResolvedConfig } from '../../../swarm-config/types/index.ts';
import type { NewRun, RunRequest } from '../create.ts';
import { checkedImplementationContinuation } from './continuation.ts';
import { checkedSingleUnit } from './validate.ts';
import { checkedUnitPlan } from '../unit-plan/validate.ts';
import { checkedProgressObservations } from '../observations/policy.ts';

/** Capture independent opt-ins once, using the effective pipeline, never a refreshed snapshot. */
export function captureUnitPolicies(
  input:
    | Pick<
        NewRun,
        | 'pipeline'
        | 'singleUnit'
        | 'unitPlan'
        | 'progressObservations'
        | 'implementationContinuation'
        | 'continuationEnvelope'
      >
    | RunRequest,
  config: ResolvedConfig,
) {
  const singleUnit = checkedSingleUnit(input.singleUnit, config, input.pipeline);
  const unitPlan = checkedUnitPlan(
    input.unitPlan,
    config,
    input.pipeline,
    input.implementationContinuation,
    input.singleUnit,
  );
  const configured = findPipeline(config, input.pipeline)?.continuationEnvelope;
  const continuationEnvelope = structuredClone(
    'continuationEnvelope' in input && input.continuationEnvelope !== undefined
      ? input.continuationEnvelope
      : (configured ?? null),
  );
  return {
    singleUnit,
    progressObservations: checkedProgressObservations(
      input.progressObservations,
      !!(singleUnit || unitPlan),
    ),
    unitPlan,
    continuationEnvelope,
    implementationContinuation: checkedImplementationContinuation(
      input.implementationContinuation,
      singleUnit ??
        (unitPlan
          ? {
              v: 1,
              stepId: unitPlan.stepId,
              unitId: 'pending',
              planRevision: 'pending',
              unitRevision: 'pending',
              inputRev: 'pending',
              budgetMs: input.implementationContinuation!.stepAgentMs,
            }
          : null),
      continuationEnvelope,
    ),
  };
}
