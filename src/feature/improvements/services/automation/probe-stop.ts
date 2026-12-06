import type { ProbeIntent } from '../../types/index.ts';
import type {
  ImprovementAdmissionPort,
  ImprovementProbeExperimentsPort,
} from '../../ports/index.ts';

/** Existing experiments own their slot until physical workers settle, not merely until stop. */
export async function stopProbe(
  deps: { experiments: ImprovementProbeExperimentsPort; admission: ImprovementAdmissionPort },
  record: ProbeIntent,
): Promise<string[]> {
  const stopped =
    record.status === 'running' || record.status === 'admitted'
      ? await deps.experiments.stop(record.experimentId)
      : [];
  // A lost/failed start may have left an admission without any executor experiment, even when
  // the durable intention says running. Stop's returned ids alone cannot distinguish this case.
  if ((await deps.experiments.result(record.experimentId)) === null) {
    await deps.admission.release?.(record.experimentId);
  }
  return stopped;
}
