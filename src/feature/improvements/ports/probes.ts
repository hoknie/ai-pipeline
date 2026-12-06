import type {
  Candidate,
  ImprovementState,
  ProbePlanSnapshot,
  ProbeRunLink,
} from '../types/index.ts';

/**
 * Pins one immutable source and the two variant snapshots of an automatic plan. Implemented by
 * the composition root against the runs of the candidate's evidence; the improvement feature
 * never reads runs or project files itself.
 */
export interface ImprovementProbePlanPort {
  /** The pinned plan, or why it cannot be prepared right now. */
  prepare(input: {
    state: ImprovementState;
    candidate: Candidate;
    repetitions: number;
  }): Promise<ProbePlanSnapshot | { reason: string }>;
  /** Rechecks a persisted plan immediately before admission; never substitutes another input. */
  verify?(input: {
    state: ImprovementState;
    candidate: Candidate;
    plan: ProbePlanSnapshot;
  }): Promise<{ reason: string } | null>;
}

/** How the existing comparison judged a finished experiment: no second criterion here. */
export interface ProbeExperimentOutcome {
  status: 'running' | 'ready' | 'budget_exhausted' | 'failed';
  finished: boolean;
  /** Stable reference to the saved comparison; the same string the result events cite. */
  comparisonRef: string;
  outcome: 'positive' | 'insufficient' | 'unsafe';
  reason: string | null;
  winner: string | null;
  spent: { runs: number; tokens: number; unknownTokens: boolean };
  /** All members materialized so far, including later repetition batches. */
  runIds?: ProbeRunLink[];
}

export interface ImprovementProbeExperimentsPort {
  /** Cheap executor/telemetry revision; unchanged retired history needs no comparison or git check. */
  observationKey?(id: string): string;
  /**
   * Creates (or resumes) the experiment of an already admitted plan under the same id. The run
   * ids of created members come back, one per plan member, never a second id for one member.
   */
  start(plan: {
    id: string;
    repository: string;
    pipeline: string;
    plan: ProbePlanSnapshot;
    fingerprint: string;
  }): Promise<{ runIds: ProbeRunLink[] }>;
  /** The outcome of the experiment; null while its plan is unknown to the executor. */
  result(id: string): Promise<ProbeExperimentOutcome | null>;
  /** Asks the executor to stop the runs of this experiment that are still active. */
  stop(id: string): Promise<string[]>;
}
