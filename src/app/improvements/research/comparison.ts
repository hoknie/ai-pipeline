import type { RunsServices } from '../../../feature/runs/services/index.ts';
import {
  versusOf,
  SIGNIFICANCE_LEVEL,
  MIN_DECIDING_PAIRS,
} from '../../../feature/runs/types/index.ts';
import type { ResearchComparison } from '../../../feature/improvements/types/index.ts';

/** Cross-feature projection stays in app; the experiment owner calculates the signal. */
export function researchComparison(runs: RunsServices) {
  return async (experimentId: string, repository: string): Promise<ResearchComparison | null> => {
    const { experiment, comparison } = await runs.probes.decisionSnapshot(experimentId);
    if (experiment.repository !== repository) return null;
    const versus = comparison.versus[0];
    if (!versus) return null;
    const pairs: ResearchComparison['pairs'] = [];
    for (let repetition = 1; repetition <= experiment.repetitions; repetition += 1) {
      const observations = comparison.observations.filter((o) => o.repetition === repetition);
      const base = observations.find((o) => o.candidate === versus.baseline);
      const other = observations.find((o) => o.candidate === versus.candidate);
      // Use the same owner rule for each pair, retaining the full comparison's input guard.
      const one = versusOf(
        versus.candidate,
        versus.baseline,
        observations.map((o) => ({ ...o, repetition: 1 })),
        1,
      );
      pairs.push({
        repetition,
        baselineRunId: base?.runId ?? null,
        candidateRunId: other?.runId ?? null,
        outcome:
          !versus.sameInput || one.pairs === 0
            ? 'unknown'
            : one.wins
              ? 'win'
              : one.losses
                ? 'loss'
                : 'tie',
      });
    }
    return {
      status: comparison.status,
      reason: comparison.reason,
      winner: comparison.winner,
      baseline: versus.baseline,
      candidate: versus.candidate,
      wins: versus.wins,
      losses: versus.losses,
      ties: versus.ties,
      unknown: experiment.repetitions - versus.pairs,
      pValue: versus.pValue,
      significant: versus.significant,
      sameInput: versus.sameInput,
      minimumPairs: MIN_DECIDING_PAIRS,
      significanceLevel: SIGNIFICANCE_LEVEL,
      pairs,
    };
  };
}
