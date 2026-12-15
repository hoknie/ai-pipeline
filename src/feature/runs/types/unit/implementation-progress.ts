import { rejected } from '../../../../platform/errors/index.ts';
import {
  findPipeline,
  groupPipeline,
  type ResolvedConfig,
} from '../../../swarm-config/types/index.ts';

export interface ImplementationProgressPolicy {
  readonly v: 1;
  readonly mode: 'off' | 'observe' | 'enforce';
}

/** Also used on reload: never interpret an unknown persisted mode as active. */
export function readImplementationProgress(value: unknown): ImplementationProgressPolicy {
  if (!value || typeof value !== 'object' || !('v' in value) || value.v !== 1)
    throw rejected('implementationProgress.v must be 1');
  const mode = 'mode' in value ? value.mode : undefined;
  if (mode !== 'off' && mode !== 'observe' && mode !== 'enforce')
    throw rejected('implementationProgress.mode must be off, observe or enforce');
  for (const key of Object.keys(value))
    if (key !== 'v' && key !== 'mode') throw rejected(`implementationProgress.${key} is unknown`);
  return { v: 1, mode };
}

export function captureImplementationProgress(
  value: ImplementationProgressPolicy | undefined,
  config: ResolvedConfig,
  pipelineId: string,
  stepId: string | undefined,
  observations: boolean,
  continuation: boolean,
): ImplementationProgressPolicy | null {
  if (value === undefined) return null;
  const policy = readImplementationProgress(value);
  if (policy.mode === 'off') return policy;
  if (!observations || !stepId || !continuation)
    throw rejected(
      'implementationProgress requires progressObservations, unit assignment and implementationContinuation',
    );
  const pipeline = findPipeline(config, pipelineId);
  const steps = pipeline ? groupPipeline(config, pipeline).steps : [];
  const reviews = steps.filter(
    (s) => s.id !== stepId && s.onReject?.goto === stepId && s.onReject.review,
  );
  if (reviews.length !== 1)
    throw rejected(
      'implementationProgress requires exactly one managed review cycle for the assigned step',
    );
  return policy;
}
