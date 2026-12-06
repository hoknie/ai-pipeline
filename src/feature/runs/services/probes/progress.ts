import {
  COMMAND_RUNTIME,
  allGroups,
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

/**
 * The measured spend with its honesty: `unknown` when a settled agent attempt never reported
 * its usage. Unknown is not zero and not a saving; a finite ceiling stops the experiment when
 * the spend of a settled batch cannot be proven.
 */
export function spentTokensDetailed(
  states: ProbeStates,
  experiment: ProbeExperiment,
): { tokens: number; unknown: boolean } {
  let tokens = 0;
  let unknown = false;
  for (const run of experiment.runs) {
    const state = states.lookup(run.runId);
    if (state === undefined) continue;
    tokens += probeTokens(state);
    if (!isRunFinished(state)) continue;
    for (const group of allGroups(state)) {
      for (const attempt of group.attempts) {
        if (attempt.runtime === COMMAND_RUNTIME) continue;
        if (attempt.status !== 'running' && attempt.usage === null) unknown = true;
      }
    }
  }
  return { tokens, unknown };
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
