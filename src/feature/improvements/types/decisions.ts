import type { Candidate, Experiment, Hypothesis, ImprovementScope, Proposal } from './entities.ts';
import type { ImprovementState } from './state.ts';
import type { GenerationOperation } from './generation.ts';

export interface DecisionBinding extends ImprovementScope {
  state: ImprovementState;
  proposal: Proposal;
  experiment: Experiment;
  candidate: Candidate;
  hypothesis: Hypothesis;
  plan: import('./generation.ts').ProbePlanSnapshot;
}
export interface DecisionEdit extends ImprovementScope {
  tree?: unknown;
  config?: import('../../swarm-config/types/index.ts').ResolvedConfig;
  baseSourceVersions?: Record<string, string>;
  variant?: string;
  sourceKind: 'managed';
  file: string;
  step: string;
  before: string;
  after: string;
  diff: string;
  beforeSnapshot: string;
  afterSnapshot: string;
  sourceVersions: Record<string, string>;
  operation: GenerationOperation;
}
export interface DecisionPreview extends DecisionEdit {
  staleReason?: string;
  rejectionOnly?: boolean;
  proposalId: string;
  improvementId: string;
  expectedRevision: number;
  previewDigest: string;
  evidence: string[];
  comparisonRef: string;
}
export interface DecisionCommand {
  repository: string;
  proposalId: string;
  expectedRevision: number;
  previewDigest: string;
  requestId: string;
  reason?: string;
}
export interface DecisionControlCommand {
  repository: string;
  decisionId: string;
  expectedRevision: number;
  previewDigest: string;
  requestId: string;
}
export interface DecisionContext {
  /** Opaque server-owned session context; never derived from command JSON. */
  session: unknown;
}
export type DecisionAction = 'accept' | 'reject' | 'rollback' | 'reset';
export type DecisionConsent =
  | (DecisionCommand & { action: 'accept' })
  | (DecisionCommand & { action: 'reject' })
  | (DecisionControlCommand & { action: 'rollback' })
  | (DecisionControlCommand & { action: 'reset' });
export interface DecisionConfirmation {
  request: DecisionConsent;
  subject: string | null;
  expiresAt: number;
  preview: DecisionPreview;
}
export interface DecisionAuthorization {
  reason?: string;
  decisionId?: string;
  action: DecisionAction | 'read';
  repository: string;
  pipeline: string;
  proposalId: string;
  expectedRevision: number;
  previewDigest: string;
  requestId?: string;
  sourceRootIds: string[];
}
export interface DecisionReceipt {
  publication?: {
    beforeSnapshot: string;
    afterSnapshot: string;
    diff: string;
  };
  id: string;
  action: DecisionAction;
  actor: string;
  at: number;
  requestId: string;
  proposalId: string;
  improvementId: string;
  expectedRevision: number;
  previewDigest: string;
  reason?: string;
  preview: DecisionPreview;
  decisionId?: string;
}
export interface ActiveImprovementOverlay extends DecisionEdit {
  decisionId: string;
  revision: number;
}
