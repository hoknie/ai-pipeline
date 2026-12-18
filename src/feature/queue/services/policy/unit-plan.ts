import { applySkip, captureUnitPolicies } from '../../../runs/types/index.ts';
import { applyVariant, type ResolvedConfig } from '../../../swarm-config/types/index.ts';
import type { ItemFields } from '../../types/index.ts';

export type ItemPolicies = Pick<
  ItemFields,
  | 'singleUnit'
  | 'unitPlan'
  | 'implementationContinuation'
  | 'progressObservations'
  | 'implementationProgress'
  | 'unitEscalation'
>;

/** Validate creation policies against the same effective pipeline used when the item starts. */
export function checkUnitPolicies(
  config: ResolvedConfig,
  pipeline: string,
  variant: string,
  skipped: string[],
  {
    singleUnit,
    unitPlan,
    implementationContinuation,
    progressObservations,
    implementationProgress,
    unitEscalation,
  }: ItemPolicies,
): void {
  const policies = {
    singleUnit,
    unitPlan,
    implementationContinuation,
    progressObservations,
    implementationProgress,
    unitEscalation,
  };
  if (Object.values(policies).every((value) => value === undefined)) return;
  const effective = applySkip(applyVariant(config, pipeline, variant), pipeline, skipped);
  captureUnitPolicies({ pipeline, ...policies }, effective);
}
