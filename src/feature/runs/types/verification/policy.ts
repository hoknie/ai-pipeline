import type { ResolvedConfig, VerificationPolicyV1 } from '../../../swarm-config/types/index.ts';

/** Creation-only metadata, independent of the executor configuration a run can refresh. */
export interface FrozenVerificationPolicy {
  v: 1;
  pipelines: Record<
    string,
    Record<string, { requiredChecks: string[]; policy: VerificationPolicyV1 }>
  >;
}

export function captureVerificationPolicy(config: ResolvedConfig): FrozenVerificationPolicy | null {
  const pipelines: FrozenVerificationPolicy['pipelines'] = {};
  for (const pipeline of config.pipelines) {
    const entries = pipeline.steps.flatMap((step) => {
      const review = step.onReject?.review;
      return review?.verification
        ? [
            [
              step.id,
              { requiredChecks: review.requiredChecks, policy: review.verification },
            ] as const,
          ]
        : [];
    });
    if (entries.length) pipelines[pipeline.id] = structuredClone(Object.fromEntries(entries));
  }
  return Object.keys(pipelines).length ? { v: 1, pipelines } : null;
}
