import { rejected } from '../../../../platform/errors/index.ts';
import { groupPipeline, type ResolvedConfig } from '../../../swarm-config/types/index.ts';
import type { SingleUnitDescriptor } from './model.ts';

export function checkedSingleUnit(
  value: SingleUnitDescriptor | null | undefined,
  config: ResolvedConfig,
  pipelineId: string,
): SingleUnitDescriptor | null {
  if (value == null) return null;
  if (value.v !== 1) throw rejected('singleUnit.v must be 1');
  for (const field of ['stepId', 'unitId', 'planRevision', 'unitRevision', 'inputRev'] as const) {
    if (typeof value[field] !== 'string' || !value[field].trim() || value[field].length > 200)
      throw rejected(`singleUnit.${field} must be a nonempty string of at most 200 characters`);
  }
  if (!Number.isSafeInteger(value.budgetMs) || value.budgetMs < 0)
    throw rejected('singleUnit.budgetMs must be a nonnegative safe integer');
  const pipeline = config.pipelines.find((item) => item.id === pipelineId);
  const steps = pipeline ? groupPipeline(config, pipeline).steps : [];
  if (
    !steps.some((step) => step.id === value.stepId) ||
    !steps.some(
      (step) =>
        step.id !== value.stepId && step.onReject?.goto === value.stepId && step.onReject.review,
    )
  )
    throw rejected(
      'singleUnit.stepId must name a managed implementation step of the effective pipeline',
    );
  return structuredClone(value);
}
