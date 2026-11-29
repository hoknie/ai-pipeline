import {
  isRunFinished,
  probeTokens,
  type ProbeExperiment,
  type ProbeStates,
} from '../../types/index.ts';

/** The tokens the probes of the experiment have used so far, live attempts included. */
export function spentTokens(states: ProbeStates, experiment: ProbeExperiment): number {
  return experiment.runs.reduce((total, run) => {
    const state = states.lookup(run.runId);
    return total + (state === undefined ? 0 : probeTokens(state));
  }, 0);
}

/** Every run of the repetition has settled: the experiment may spend its budget and go on. */
export function batchDone(
  states: ProbeStates,
  experiment: ProbeExperiment,
  repetition: number,
): boolean {
  const runs = experiment.runs.filter((run) => run.repetition === repetition);
  if (runs.length === 0) return false;
  return runs.every((run) => {
    const state = states.lookup(run.runId);
    return state !== undefined && isRunFinished(state);
  });
}
