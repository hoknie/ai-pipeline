import {
  applySkip,
  captureManagedImplementation,
  captureUnitPolicies,
  restoreManagedImplementation,
} from '../../../runs/types/index.ts';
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
  | 'managedTemplate'
>;

/** Validate creation policies against the same effective pipeline used when the item starts. */
export function checkUnitPolicies(
  config: ResolvedConfig,
  pipeline: string,
  variant: string,
  skipped: string[],
  provider: string | null | undefined,
  atCreation: boolean,
  {
    singleUnit,
    unitPlan,
    implementationContinuation,
    progressObservations,
    implementationProgress,
    unitEscalation,
    managedTemplate,
  }: ItemPolicies,
) {
  const policies = {
    singleUnit,
    unitPlan,
    implementationContinuation,
    progressObservations,
    implementationProgress,
    unitEscalation,
  };
  const input = { pipeline, provider, ...policies };
  const applied = applyVariant(config, pipeline, variant);
  const effective = applySkip(applied, pipeline, skipped);
  if (managedTemplate) {
    const restored = restoreManagedImplementation(input, effective, managedTemplate, variant);
    captureUnitPolicies({ pipeline, ...restored.policy }, restored.config);
    return managedTemplate;
  }
  if (atCreation) {
    const snapshot = captureManagedImplementation(input, applied, effective, variant);
    if (snapshot) return snapshot;
  }
  captureUnitPolicies(input, effective);
  return undefined;
}
