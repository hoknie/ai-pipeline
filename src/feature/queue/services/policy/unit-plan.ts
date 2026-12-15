import { applySkip, captureUnitPolicies } from '../../../runs/types/index.ts';
import { applyVariant, type ResolvedConfig } from '../../../swarm-config/types/index.ts';
import type { ItemFields } from '../../types/index.ts';

/** Validate creation policies against the same effective pipeline used when the item starts. */
export function checkUnitPolicies(
  config: ResolvedConfig,
  pipeline: string,
  variant: string,
  skipped: string[],
  policies: Pick<
    ItemFields,
    'singleUnit' | 'unitPlan' | 'implementationContinuation' | 'progressObservations'
  >,
): void {
  if (Object.values(policies).every((value) => value === undefined)) return;
  const effective = applySkip(applyVariant(config, pipeline, variant), pipeline, skipped);
  captureUnitPolicies({ pipeline, ...policies }, effective);
}
