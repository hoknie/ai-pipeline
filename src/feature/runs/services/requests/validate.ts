import { rejected } from '../../../../platform/errors/index.ts';
import { captureUnitPolicies } from '../../types/unit/snapshot.ts';
import {
  applyVariant,
  DEFAULT_VARIANT,
  checkVariant,
  findPipeline,
  variantSkip,
  type ResolvedConfig,
} from '../../../swarm-config/types/index.ts';
import {
  applySkip,
  checkedSingleUnit,
  checkedImplementationContinuation,
  checkSkip,
  type RunRequest,
} from '../../types/index.ts';

/** Refuse invalid input against the effective pipeline before writing any run refs. */
export function validateRunInput(config: ResolvedConfig, params: RunRequest): void {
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
    params.unitEscalation === undefined
  )
    return;
  const variant = params.variant ?? DEFAULT_VARIANT;
  const variantError = checkVariant(config, params.pipeline, variant);
  if (variantError !== null) throw rejected(variantError);
  const effective = applySkip(applyVariant(config, params.pipeline, variant), params.pipeline, [
    ...variantSkip(config, params.pipeline, variant),
    ...(params.skip ?? []),
  ]);
  captureUnitPolicies(params, effective);
}
