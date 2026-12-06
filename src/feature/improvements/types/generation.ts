import type {
  AnalysisFact,
  AnalysisInput,
  AnalyzerGuarantee,
  AnalyzerResponse,
} from './analysis.ts';
import type { Hypothesis } from './entities.ts';

/** Exactly one edit; scope and evidence are supplied by the trusted hypothesis. */
export type GenerationOperation =
  | { kind: 'additional_prompt'; text: string }
  | { kind: 'skill_reference'; skill: string; replaces?: string };

export interface GenerationOutput {
  schemaVersion: 1;
  operation: GenerationOperation;
}

export interface GenerationInput extends AnalysisInput {
  hypothesis: Hypothesis;
  /** Frozen executable baseline, not a path into the user's working tree. */
  baseSnapshot: string;
  /** Trusted, minimal editable context; excludes runtime environment and MCP credentials. */
  generationContext?: AnalysisFact;
}

export interface GeneratorRequest extends GenerationInput {
  guarantee: AnalyzerGuarantee;
  maxOutputBytes: number;
}

export type GeneratorGuarantee = AnalyzerGuarantee;
/** Output stays untrusted until parseGenerationResponse and materialization succeed. */
export type GeneratorResponse = AnalyzerResponse;

/** One pinned variant of an automatic probe plan: a variant id with its resolved configuration. */
export interface ProbeVariantSnapshot {
  variant: string;
  /** Canonical resolved configuration, reproduced verbatim for every repetition. */
  config: string;
  /** sha256 of `config`; rechecked before every use instead of rereading the project file. */
  digest: string;
}

/** The immutable input of an automatic plan: one source and two pinned variant snapshots. */
export interface ProbePlanSnapshot {
  /** The run whose task the probes repeat; also the key of the shared probe budget. */
  rootRunId: string;
  sourceGroup: string;
  task: string;
  baseCommit: string;
  /** Frozen launch context; legacy plans without it must be prepared again before admission. */
  input?: {
    groupTitle: string;
    split: boolean;
    provider: string | null;
    skip: string[];
    attachments: { id: string; fileName: string; size: number; mediaType: string }[];
    attachmentDigests?: Record<string, string>;
    number: number;
    skills: { path: string; digest: string; name?: string; runtime?: string }[];
  };
  /** Repetitions per candidate; admission reserves every place of both variants at once. */
  repetitions: number;
  baseline: ProbeVariantSnapshot;
  candidate: ProbeVariantSnapshot;
}

export type ProbeIntentStatus = 'planned' | 'admitted' | 'running' | 'done' | 'cancelled';

export interface ProbeRunLink {
  candidate: string;
  repetition: number;
  runId: string;
}

/**
 * A durable intention to probe a published candidate, written in the publication transaction.
 * The same record survives restarts, so a repeated readiness event never becomes a second
 * experiment; the plan is pinned once and verified by digests before every use.
 */
export interface ProbeIntent {
  id: string;
  improvementId: string;
  candidateId: string;
  repository: string;
  pipeline: string;
  /** The policy revision the intention was published under; rechecked before every spend. */
  policyRevision: string;
  status: ProbeIntentStatus;
  admissionReason?: import('./state.ts').ImprovementReason;
  spent?: { runs: number; tokens: number; unknownTokens: boolean };
  observationKey?: string;
  runIds?: ProbeRunLink[];
  plan: ProbePlanSnapshot | null;
  /** The run-probes experiment id, fixed before admission: one id binds reserve and experiment. */
  experimentId: string;
  /** The saved comparison of the finished experiment, as referenced by the improvement result. */
  comparisonRef: string | null;
  /** The last transient refusal; rewritten only when its text changes. */
  reason: string | null;
  updatedAt: number;
}
