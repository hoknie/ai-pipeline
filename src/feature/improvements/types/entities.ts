export interface ImprovementScope {
  repository: string;
  pipeline: string;
}

export interface ImprovementVersion extends ImprovementScope {
  improvementId: string;
  rev: number;
  policyRevision: string;
  sourceVersions: Record<string, string>;
  sourceRootIds: string[];
}

export interface Problem extends ImprovementVersion {
  kind: 'problem';
  id: string;
  patternKey: string;
  factRefs: string[];
}
export interface Hypothesis extends ImprovementVersion {
  kind: 'hypothesis';
  id: string;
  problemId: string;
  expectedSignal: string;
  /** Absent only on hypotheses persisted before structured analysis was introduced. */
  patternId?: string;
  sourceIds?: string[];
  /** Independent roots of the validated evidence subset, not all historical Problem roots. */
  evidenceRootIds?: string[];
  hypothesis?: string;
  target?: HypothesisTarget;
  predictedSignal?: PredictedSignal;
}
export interface HypothesisTarget {
  pipeline: string;
  step: string;
  changeKind: 'additional_prompt' | 'skill_reference';
}
export interface PredictedSignal {
  code: 'review_return' | 'rejection' | 'apply_conflict' | 'attempt_limit';
  direction: 'increase' | 'decrease';
}
export interface AnalysisResponse {
  patternId: string;
  sourceIds: string[];
  hypothesis: string;
  target: HypothesisTarget;
  predictedSignal: PredictedSignal;
}
export interface Candidate extends ImprovementVersion {
  kind: 'candidate';
  id: string;
  hypothesisId: string;
  baseDigest: string;
  resultDigest: string;
  baseSnapshot: string;
  resultSnapshot: string;
  diff: string;
  /** Absent on candidates persisted before isolated generation was introduced. */
  provenance?: {
    operation: import('./generation.ts').GenerationOperation;
    target: HypothesisTarget;
    baselineVersions: Record<string, string>;
    evidence: string[];
    expectedSignal: string;
    previousDecisions?: string[];
    generator: {
      id: string;
      model: string;
      schemaVersion: number;
      attempt: number;
      policyRevision: string;
    };
  };
}
export interface Experiment extends ImprovementVersion {
  kind: 'experiment';
  id: string;
  candidateId: string;
  sourceRootId: string;
  runExperimentId: string;
  admissionId: string;
}
export interface Proposal extends ImprovementVersion {
  kind: 'proposal';
  id: string;
  experimentId: string;
  comparisonRef: string;
  recommendation: 'positive';
}
export interface Decision extends ImprovementVersion {
  kind: 'decision';
  id: string;
  proposalId: string;
  actor: string;
  outcome: 'accepted' | 'rejected';
  at: number;
  shownDigest: string;
  shownRevision: number;
}
export type ImprovementEntity = Problem | Hypothesis | Candidate | Experiment | Proposal | Decision;
