import type { RunCreated } from '../create.ts';
import type { ResolvedConfig } from '../../../swarm-config/types/index.ts';
import type { ProbeSummary } from './harness-comparison.ts';
import { runId } from '../create.ts';
import type { RunAttachment, RunState } from '../run.ts';

/**
 * What a contrast experiment may spend. `maxRuns` is the hard stop: a plan above it is refused and
 * no more runs are created. `maxTokens` is checked before every repetition and stops the creation
 * of further probes; the runs already created are not cancelled.
 */
export interface ProbeBudget {
  /** The most runs the experiment may create; a plan above it is refused. */
  maxRuns: number;
  /** The most tokens the created runs may use; above it no further probe is created. */
  maxTokens: number | null;
}

/** One run of an experiment: the candidate it probes and the repetition it stands for. */
export interface ProbeRun {
  runId: string;
  candidate: string;
  repetition: number;
}

/** Why the experiment has fewer runs than its plan: the token budget, a probe that did not start,
 * or the cancel of the improvement that owns it. */
export type ProbeStop = 'tokens' | 'creation_failed' | 'cancelled';

/**
 * The pinned resolved configuration of one candidate: every repetition of the variant repeats it
 * instead of reading `swarm.yaml` again. Present on automatic plans from the first repetition;
 * manual plans pin the configuration after the first run of the variant, as before.
 */
export type ProbePinnedConfigs = Record<string, ResolvedConfig>;

/** Immutable non-config launch input of an automatic experiment. */
export interface ProbeLaunchInput {
  groupTitle: string;
  split: boolean;
  provider: string | null;
  skip: string[];
  attachments: RunAttachment[];
  attachmentDigests?: Record<string, string>;
  number: number;
  skills: { path: string; digest: string; name?: string; runtime?: string }[];
}

/** A candidate is a pipeline variant: the harness overlay the pipeline describes. */
export interface ProbeExperiment {
  id: string;
  repository: string;
  /** The run whose task and base commit the probes repeat. */
  sourceRun: string;
  /** The group of the source run whose task is probed. */
  sourceGroup: string;
  /** The title of that group: the probes use it too, so their input is the input of the source. */
  groupTitle: string;
  /** The probed group is the split step: the probes split the task again, as the source did. */
  split: boolean;
  pipeline: string;
  task: string;
  /** The commit every probe starts from: one input, several outputs. */
  baseCommit: string;
  /** The provider of the source run: the probes keep the configuration, not only the harness. */
  provider: string | null;
  /** Steps the source run skipped; the probes skip them too. */
  skip: string[];
  /** Variant ids in the order of the experiment; the first one is the baseline. */
  candidates: string[];
  /** Runs per candidate. */
  repetitions: number;
  budget: ProbeBudget;
  /** Runs the plan asked for; `runs` is shorter when the experiment stopped early. */
  planned: number;
  /** Why the creation of runs stopped early; null when every planned run was created. */
  stopped: ProbeStop | null;
  /** The error of the launcher that stopped the experiment; null when none did. */
  stopReason: string | null;
  runs: ProbeRun[];
  /** Durable launch intents; an array from the initial save marks the exact-identity protocol.
   * Absent on legacy plans whose missing members cannot safely be recreated. */
  pendingRuns?: ProbeRun[];
  createdAt: number;
  /** The proposal file of a finished experiment; null before it is written. */
  proposalPath: string | null;
  /**
   * True when an automatic improvement plan owns the experiment: its whole plan was admitted in
   * advance, it starts after ordinary work and rechecks the effective permissions before every
   * new batch. Absent on manual experiments.
   */
  automatic?: boolean;
  /** The immutable identity of the admitted plan; the executor refuses another content. */
  planFingerprint?: string;
  /** The resolved configuration of each variant, pinned once for every repetition. */
  configs?: ProbePinnedConfigs;
  input?: ProbeLaunchInput;
  /** Why the next batch is not created yet; a wait, not a stop. Null when nothing holds it. */
  waiting?: string | null;
}

/** A run of an experiment a candidate and a repetition stand for. */
export interface ProbeRunSpec {
  candidate: string;
  repetition: number;
}

/** The request of the probe runner: a run of the same task and base with one variant of the harness. */
export interface ProbeRunRequest {
  /** Automatic ownership must stay recognizable even if its experiment file is lost. */
  automatic?: boolean;
  /** Preallocated by the experiment and persisted before invoking the launcher. */
  runId?: string;
  repository: string;
  pipeline: string;
  /** The title of the probed group; it goes into the step input of the agents. */
  groupTitle: string;
  /** The probe repeats the split step of the source: the task is split again. */
  split: boolean;
  task: string;
  baseCommit: string;
  variant: string;
  /** The provider of the source run: the only change between the probes is the harness. */
  provider: string | null;
  /** Steps the source run skipped. */
  skip: string[];
  /** Files attached to the task of the source run. */
  attachments: RunAttachment[];
  /** The task number of the source run: probes belong to that task. */
  number: number;
  /** The title of the probe run itself; the group title stays the title of the source group. */
  title: string;
  /** The main run the probe belongs to: it makes the probe a probe from the moment of creation. */
  probeOf: string;
  /**
   * The resolved configuration to repeat; absent: the first repetition reads `swarm.yaml` as the
   * source did. A repetition takes the configuration of the first run of its variant, so an edit
   * of the file cannot change the input of a running experiment.
   */
  config?: ResolvedConfig | undefined;
}

/** Creates a probe run; the runs feature implements it. */
export interface ProbeLauncher {
  createProbe(request: ProbeRunRequest): Promise<RunCreated>;
}

/** The runs an experiment reads; the states of the runs feature implement it. */
export interface ProbeStates {
  lookup(id: string): RunState | undefined;
}

/** Whether the merged result of a run would apply cleanly on its base; conflicts name the files. */
export interface ProbeCheckResult {
  applied: boolean;
  conflicts: string[];
}

export type ProbeCheck = (state: RunState) => Promise<ProbeCheckResult>;

/** Where the experiments and their proposals live. */
export interface ProbeStore {
  save(experiment: ProbeExperiment): void;
  load(id: string): ProbeExperiment | null;
  /** Every stored experiment; the runner resumes the unfinished ones after a restart. */
  list(): ProbeExperiment[];
  /** Writes the proposal of a finished experiment and returns its path. */
  writeProposal(id: string, markdown: string): string;
}

/** The queue every change of a run goes through: it also decides when the probes advance. */
export interface ProbeQueue {
  serial<T>(work: () => Promise<T>): Promise<T>;
  /** The daemon is stopping: nothing new starts. */
  readonly stopping: boolean;
  /**
   * Why an automatic probe of the repository must not start now (a stopped task queue, a
   * disabled area); null when it may. Manual probes never ask.
   */
  automaticProbeHold?(
    repository: string,
    experimentId?: string,
    provider?: string | null,
    runId?: string,
    issuing?: readonly string[],
  ): string | null;
}

/** The request that starts an experiment. */
export interface ProbeStartRequest {
  runId: string;
  group?: string | null | undefined;
  candidates: string[];
  repetitions: number;
  maxRuns: number;
  maxTokens?: number | null | undefined;
}

/**
 * One admitted automatic plan: the whole experiment is already reserved in the shared budget
 * under `id`. The resolved configuration of both variants is pinned; the remaining launch input
 * (provider, skip, attachments, task number, group title) is taken from the source run.
 */
export interface ProbeAdmittedPlan {
  sourceRun: string;
  sourceGroup: string;
  task: string;
  baseCommit: string;
  input?: ProbeLaunchInput;
  repetitions: number;
  /** Baseline first; each variant with its one pinned resolved configuration. */
  candidates: { variant: string; config: ResolvedConfig }[];
}

/** The internal entry of an already paid plan: the same id as its admission, never a manual start. */
export interface ProbeAdmittedStart {
  /** The id of the reservation and of the experiment: one id, one plan. */
  id: string;
  plan: ProbeAdmittedPlan;
  /** The immutable identity of the plan; another content under this id is refused. */
  fingerprint: string;
}

/** What the probes of a run do with one candidate: the objective signal and the cost. */
export interface ProbeObservation {
  candidate: string;
  repetition: number;
  runId: string;
  finished: boolean;
  groups: number;
  merged: number;
  /** Files of the merged result that conflict on the base; 0 when it applies cleanly. */
  conflicts: number | null;
  /** Every group merged and the result applies cleanly on the base: the only full success. */
  clean: boolean;
  denials: number;
  outsideChanges: number;
  verdicts: { done: number; rejected: number; needs_human: number };
  tokens: number;
  /** Why the isolated check of the result could not run; null when it did. */
  error: string | null;
  /**
   * The keys of the input the probe repeated; null while the run has no state. A pair votes only
   * when the contexts of the experiment match and each variant repeats one configuration.
   */
  input: { context: string; config: string } | null;
  /** Detailed per-run evidence, when the comparison is built by the probe service. */
  summary?: ProbeSummary;
}

/** The signal of one candidate over its runs. */
export interface ProbeScore {
  candidate: string;
  runs: number;
  finished: number;
  /** Finished probes whose delivery check failed: not part of the pairs or of `cleanRate`. */
  errors: number;
  clean: number;
  groups: number;
  merged: number;
  /** Total conflicts, unknown when any observation lacks a check result. */
  conflicts: number | null;
  denials: number;
  outsideChanges: number;
  verdicts: { done: number; rejected: number; needs_human: number };
  tokens: number;
  /** Share of finished probes with a working check that came out clean; 0 when none did. */
  cleanRate: number;
}

/** How one candidate compares with the baseline over the paired repetitions. */
export interface ProbeVersus {
  candidate: string;
  baseline: string;
  pairs: number;
  wins: number;
  losses: number;
  ties: number;
  /** Two-sided exact sign test on the pairs a clean and an unclean probe decided. */
  pValue: number;
  /** Enough decided pairs and p below the level: only then the difference is a signal. */
  significant: boolean;
  /** False when the finished probes repeat different inputs: the pairs decided nothing. */
  sameInput: boolean;
}

export type ProbeStatus = 'running' | 'ready' | 'budget_exhausted' | 'failed';

/** The id of an experiment: a run id with a `pr` prefix, free of the ids of runs. */
export function probeId(now: number, random: number): string {
  return `pr${runId(now, random)}`;
}

/** What changes if the winner is taken: the only form a probe ever reaches a person. */
export interface ProbeProposal {
  /** Candidate to use; the baseline id means the harness stays as it is. */
  winner: string | null;
  what: string;
  why: string[];
  markdown: string;
}

/** The comparison of the probes of one experiment. */
export interface ProbeComparison {
  status: ProbeStatus;
  observations: ProbeObservation[];
  scores: ProbeScore[];
  versus: ProbeVersus[];
  winner: string | null;
  reason: string;
  spent: { runs: number; tokens: number };
  proposal: ProbeProposal | null;
}

/** What a client gets for an experiment. */
export interface ProbeView {
  experiment: Omit<ProbeExperiment, 'configs' | 'input' | 'planFingerprint'>;
  status: ProbeStatus;
  comparison: ProbeComparison;
  proposalPath: string | null;
  /** What the request could not promise, e.g. too few repetitions for a significant winner. */
  warnings: string[];
}
