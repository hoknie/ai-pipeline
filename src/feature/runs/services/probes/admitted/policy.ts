import type { ProbeExperiment, RunState } from '../../../types/index.ts';
import type { RunProbesDependencies } from '../service.ts';

export function automaticHold(
  dependencies: RunProbesDependencies,
  experiment: ProbeExperiment,
  runId?: string,
  issuing?: readonly string[],
): string | null {
  const queue = dependencies.queue;
  return queue.automaticProbeHold === undefined
    ? 'automatic probe policy is unavailable'
    : queue.automaticProbeHold(
        experiment.repository,
        experiment.id,
        experiment.provider,
        runId,
        issuing,
      );
}

/** Never infer automatic membership from a title or source; only exact durable ids prove it. */
export function issuanceHold(
  dependencies: RunProbesDependencies,
  state: RunState,
  issuing: readonly string[],
  wait: (experiment: ProbeExperiment, reason: string | null) => void,
): string | null {
  let experiment: ProbeExperiment | undefined;
  try {
    experiment = dependencies.store
      .list()
      .find((entry) =>
        [...entry.runs, ...(entry.pendingRuns ?? [])].some(
          (member) => member.runId === state.run.id,
        ),
      );
  } catch {
    return 'the probe experiment storage cannot be verified';
  }
  if (experiment === undefined && state.run.origin === 'experiment')
    return 'the automatic probe experiment is unavailable';
  if (experiment?.automatic !== true) return null;
  const reason =
    experiment.stopped !== null
      ? `the probe experiment is ${experiment.stopped}`
      : automaticHold(dependencies, experiment, state.run.id, issuing);
  try {
    wait(experiment, reason);
  } catch (error) {
    return `the probe wait cannot be persisted: ${error instanceof Error ? error.message : String(error)}`;
  }
  return reason;
}

export function releaseUnstarted(
  dependencies: RunProbesDependencies,
  id: string,
  forget: () => void,
): Promise<void> {
  return dependencies.queue.serial(async () => {
    const experiment = dependencies.store.load(id);
    const members = [...(experiment?.runs ?? []), ...(experiment?.pendingRuns ?? [])];
    if (members.some((member) => dependencies.states.lookup(member.runId) !== undefined)) return;
    dependencies.admissions.repository.complete(id);
    forget();
  });
}
