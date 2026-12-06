import type { ProbeIntentsRepository } from '../../repositories/index.ts';
import type { ImprovementProbeExperimentsPort } from '../../ports/index.ts';
import type { ProbeIntent } from '../../types/index.ts';

/** Observation is allowed while issuance is held and after retirement; it never changes status. */
export async function observeProbe(
  deps: {
    repository: ProbeIntentsRepository;
    experiments: ImprovementProbeExperimentsPort;
    now: () => number;
  },
  record: ProbeIntent,
) {
  const observationKey = deps.experiments.observationKey?.(record.experimentId);
  if (
    (record.status === 'done' || record.status === 'cancelled') &&
    observationKey !== undefined &&
    record.observationKey === observationKey
  )
    return { record, outcome: null };
  const outcome = await deps.experiments.result(record.experimentId);
  if (!outcome) return { record, outcome };
  const latest = deps.repository.get(record.id) ?? record;
  const observed = {
    ...latest,
    spent: outcome.spent,
    runIds: outcome.runIds ?? latest.runIds,
    comparisonRef: outcome.comparisonRef || latest.comparisonRef,
    ...(observationKey === undefined ? {} : { observationKey }),
  };
  if (JSON.stringify(observed) !== JSON.stringify(latest)) {
    deps.repository.write({ ...observed, updatedAt: deps.now() });
  }
  return { record: observed, outcome };
}
