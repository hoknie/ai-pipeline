import type { Runtime, Specialist } from '../specialist.ts';
import type { ResolvedConfig } from '../settings.ts';

export type ImprovementCandidateOperation =
  | { kind: 'additional_prompt'; text: string }
  | { kind: 'skill_reference'; skill: string; replaces?: string };

/** Verified local bytes, scoped to the runtime that will resolve the reference. */
export interface ImprovementCandidateSkill {
  name: string;
  runtime: Runtime;
  path: string;
  content: string;
  digest: string;
}

export interface ImprovementCandidateInput {
  tree: unknown;
  /** Loader metadata (shared/project origins); passed directly from the captured source. */
  config?: ResolvedConfig;
  pipeline: string;
  step: string;
  variant?: string;
  operation: ImprovementCandidateOperation;
  skills: readonly ImprovementCandidateSkill[];
  modelAvailable: (specialist: Specialist, config: ResolvedConfig) => boolean;
}

export interface MaterializedImprovementCandidate {
  /** Validated editable tree; never supplied by model output. */
  tree: unknown;
  baseSnapshot: string;
  resultSnapshot: string;
  baseDigest: string;
  resultDigest: string;
  diff: string;
  variant: string;
}
