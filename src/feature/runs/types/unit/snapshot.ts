import { findPipeline, type ResolvedConfig } from '../../../swarm-config/types/index.ts';
import type { Run } from '../run.ts';
import type { SingleUnitDescriptor } from './model.ts';
import type { UnitPlanPolicy } from '../unit-plan/model.ts';
import type { ProgressObservations } from '../observations/model.ts';
import {
  checkedImplementationContinuation,
  type ImplementationContinuation,
} from './continuation.ts';
import { checkedSingleUnit } from './validate.ts';
import { captureUnitEscalation, type UnitEscalationInput } from './escalation.ts';
import { checkedUnitPlan } from '../unit-plan/validate.ts';
import { checkedProgressObservations } from '../observations/policy.ts';
import {
  captureImplementationProgress,
  type ImplementationProgressPolicy,
} from './implementation-progress.ts';

export interface UnitPolicyInput {
  unitEscalation?: UnitEscalationInput | undefined;
  singleUnit?: SingleUnitDescriptor | undefined;
  unitPlan?: UnitPlanPolicy | undefined;
  implementationContinuation?: ImplementationContinuation | undefined;
  progressObservations?: ProgressObservations | undefined;
  implementationProgress?: ImplementationProgressPolicy | undefined;
}

/** Capture independent opt-ins once, using the effective pipeline, never a refreshed snapshot. */
export function captureUnitPolicies(
  input: UnitPolicyInput & { pipeline: string; continuationEnvelope?: Run['continuationEnvelope'] },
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
    unitEscalation: captureUnitEscalation(
      input.unitEscalation,
      config,
      input.pipeline,
      singleUnit?.stepId ?? unitPlan?.stepId,
      input.implementationProgress?.mode === 'enforce',
    ),
    implementationProgress: captureImplementationProgress(
      input.implementationProgress,
      config,
      input.pipeline,
      singleUnit?.stepId ?? unitPlan?.stepId,
      !!input.progressObservations,
      !!input.implementationContinuation,
    ),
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
