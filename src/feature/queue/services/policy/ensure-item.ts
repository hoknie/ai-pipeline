import { rejected } from '../../../../platform/errors/index.ts';
import type { ConfigService } from '../../../swarm-config/services/index.ts';
import {
  checkSkip,
  type SingleUnitDescriptor,
  type ImplementationContinuation,
  type UnitPlanPolicy,
  type ProgressObservations,
} from '../../../runs/types/index.ts';
import {
  findPipeline,
  checkVariant,
  variantSkip,
  providerProblem,
} from '../../../swarm-config/types/index.ts';
import { checkUnitPolicies } from './unit-plan.ts';
export function ensureItemPolicy(
  configService: ConfigService,
  repository: string,
  pipeline: string,
  variant: string,
  skip: readonly string[],
  provider: string | null | undefined,
  singleUnit?: SingleUnitDescriptor,
  implementationContinuation?: ImplementationContinuation,
  unitPlan?: UnitPlanPolicy,
  progressObservations?: ProgressObservations,
): void {
  const config = configService.load(repository);
  if (!findPipeline(config, pipeline)) {
    const known = config.pipelines.map((candidate) => candidate.id).join(', ') || 'none';
    throw rejected(`unknown pipeline \`${pipeline}\`; known: ${known}`);
  }
  const variantError = checkVariant(config, pipeline, variant);
  if (variantError !== null) throw rejected(variantError);
  const skipped = [...variantSkip(config, pipeline, variant), ...skip];
  const error = checkSkip(config, pipeline, skipped);
  if (error !== null) throw rejected(error);
  const providerError =
    provider === null || provider === undefined ? null : providerProblem(config, provider);
  if (providerError !== null) throw rejected(providerError);
  checkUnitPolicies(config, pipeline, variant, skipped, {
    singleUnit,
    unitPlan,
    implementationContinuation,
    progressObservations,
  });
}
