import type { IpcContext } from '../types.ts';
import { canReadImprovement } from './access.ts';

/** Apply the same source-task authorization to cheap selection as to full improvements. */
export function detectionView(
  repository: string,
  pipeline: string | undefined,
  context: IpcContext,
) {
  const { config, improvements } = context.services;
  const policy = config.resolveImprovementPolicy(repository, pipeline);
  const claims = improvements.detection.claims();
  return improvements.detection
    .selectPatterns({
      repository,
      pipeline,
      windowMs: policy.history_window * 1000,
      threshold: policy.min_roots,
      cooldownMs: policy.cooldown * 1000,
    })
    .filter((pattern) => canReadImprovement(pattern, context))
    .map((pattern) => {
      const claim = claims.findLast((item) => item.patternKey === pattern.patternKey);
      return {
        patternKey: pattern.patternKey,
        repository: pattern.repository,
        pipeline: pattern.pipeline,
        step: pattern.step,
        reason: pattern.reason,
        status: pattern.status,
        sourceRootIds: pattern.sourceRootIds,
        evidenceRefs: pattern.facts.map((fact) => fact.evidenceRef),
        used: pattern.sourceRootIds.length,
        required: pattern.threshold,
        cooldownUntil: pattern.cooldownUntil,
        analysisReason:
          claim && canReadImprovement(claim.snapshot, context) ? claim.reason : undefined,
      };
    });
}
