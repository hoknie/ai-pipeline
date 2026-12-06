import { isRunFinished, type ProbeExperiment, type ProbeStates } from '../../types/index.ts';

/** Missing runs and unfinished plans are not evidence that a pending effect has ended. */
export function completedProbes(
  states: ProbeStates,
  experiments: ProbeExperiment[],
  probes: { id: string }[],
): string[] {
  const finished = (id: string): boolean => {
    const state = states.lookup(id);
    return state !== undefined && isRunFinished(state);
  };
  const materialized = (experiment: ProbeExperiment) => [
    ...experiment.runs,
    ...(experiment.pendingRuns ?? []).filter((run) => states.lookup(run.runId) !== undefined),
  ];
  const members = new Set(
    experiments.flatMap((experiment) =>
      [...experiment.runs, ...(experiment.pendingRuns ?? [])].map((run) => run.runId),
    ),
  );
  return [
    ...experiments
      .filter(
        (experiment) =>
          (experiment.stopped !== null || experiment.runs.length >= experiment.planned) &&
          materialized(experiment).every((run) => finished(run.runId)),
      )
      .map((experiment) => experiment.id),
    ...probes
      .filter((probe) => {
        const state = states.lookup(probe.id);
        return !members.has(probe.id) && state?.run.probeOf != null && isRunFinished(state);
      })
      .map((probe) => probe.id),
  ];
}
