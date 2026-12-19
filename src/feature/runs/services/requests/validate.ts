import { rejected } from '../../../../platform/errors/index.ts';
import { captureUnitPolicies, restoreManagedImplementation } from '../../types/index.ts';
import {
  applyVariant,
  DEFAULT_VARIANT,
  checkVariant,
  findPipeline,
  providerProblem,
  variantSkip,
  type ResolvedConfig,
} from '../../../swarm-config/types/index.ts';
import { applySkip, checkSkip, type RunRequest } from '../../types/index.ts';

/** Refuse invalid input against the effective pipeline before writing any run refs. */
export function validateRunInput(config: ResolvedConfig, params: RunRequest, gap?: string | null) {
  if (!findPipeline(config, params.pipeline)) {
    const known = config.pipelines.map((pipeline) => pipeline.id).join(', ') || 'none';
    throw rejected(`unknown pipeline \`${params.pipeline}\`; known: ${known}`);
  }
  const skipError = checkSkip(config, params.pipeline, params.skip ?? []);
  if (skipError !== null) throw rejected(skipError);
  if (
    params.singleUnit === undefined &&
    params.unitPlan === undefined &&
    params.implementationContinuation === undefined &&
    params.progressObservations === undefined &&
    params.implementationProgress === undefined &&
    params.unitEscalation === undefined &&
    params.managedTemplate === undefined
  )
    return;
  const variant = params.variant ?? DEFAULT_VARIANT;
  const variantError = checkVariant(config, params.pipeline, variant);
  if (variantError !== null) throw rejected(variantError);
  const effective = applySkip(applyVariant(config, params.pipeline, variant), params.pipeline, [
    ...variantSkip(config, params.pipeline, variant),
    ...(params.skip ?? []),
  ]);
  if (params.managedTemplate) {
    if (params.provider != null) {
      const problem = providerProblem(config, params.provider);
      if (problem !== null) throw rejected(problem);
    }
    const restored = restoreManagedImplementation(
      params,
      effective,
      params.managedTemplate,
      variant,
    );
    captureUnitPolicies({ pipeline: params.pipeline, ...restored.policy }, restored.config);
    if (gap) throw rejected(gap);
    return restored;
  }
  captureUnitPolicies(params, effective);
  return undefined;
}
