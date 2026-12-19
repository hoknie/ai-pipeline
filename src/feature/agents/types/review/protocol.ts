import type { VerificationPolicyV1 } from '../../../swarm-config/types/index.ts';

export const REVIEW_ITEMS_LIMIT = 50;
export const REVIEW_TEXT_LIMIT = 2000;
export const REVIEW_ID_LIMIT = 80;
export const REVIEW_SEVERITIES = ['blocker', 'major', 'minor'] as const;
export const REVIEW_ORIGINS = ['initial', 'missed', 'regression'] as const;

export interface RiskCase {
  id: string;
  scenario: string;
  expected: string;
  evidence: string;
}

export const REPAIR_AXES = ['original', 'control', 'variant', 'transition', 'recovery'] as const;
export interface Reproduction {
  test: string;
  before: string;
  after: string;
  /** Override the shared proof reference when this row used another check. */
  check?: string;
}

export interface RepairProof {
  matrix?: Record<(typeof REPAIR_AXES)[number], Reproduction>;
  before: string;
  neighbor: string;
  /** Exact command or receipt ID on this report, or a justified static argument. */
  check?: string;
  staticReason?: string;
}

export interface ReviewBoundary {
  id: string;
  invariant: string;
  normal: string;
  negative: string;
  transition: string;
  recovery: string;
}

export interface ReviewAudit {
  stage: 'design' | 'full' | 'delta';
  matrix: ReviewBoundary[];
  causes: { cause: string; ids: string[]; rounds: number }[];
  recurring: string[];
}

export interface ReviewFinding {
  cause?: string;
  justification?: { requirement: string; impact: string; baseline: string; control: string };
  relatedTo?: string;
  id: string;
  severity: (typeof REVIEW_SEVERITIES)[number];
  file: string;
  scenario: string;
  expected: string;
  evidence: string;
  origin: (typeof REVIEW_ORIGINS)[number];
  reason: string;
}

export interface ReviewClosure {
  id: string;
  evidence: string;
}

export interface ReviewReport {
  familyChecks?: ReviewClosure[];
  matrix?: ReviewBoundary[];
  boundaries?: ReviewClosure[];
  finalCheck?: { evidence: string; result?: 'approve' | 'reject' };
  findings: ReviewFinding[];
  resolved: ReviewClosure[];
  coverage?: ReviewClosure[];
}

export type ImplementationCheck =
  | { command: string; result: 'passed' | 'failed'; evidence: string; receiptId?: never }
  | { receiptId: string; command?: never; result?: never; evidence?: never };

export interface ImplementationReport {
  files: string[];
  risks?: RiskCase[];
  resolutions: { id: string; change: string; tests: string; proof?: RepairProof }[];
  checks: ImplementationCheck[];
}

export interface StrategyReport {
  changes?: { cause: string; failed: string; replacement: string; test: string }[];
  summary: string;
  slices: { title: string; acceptance: string }[];
}

/** A compact handoff; the full reports remain in the attempt history. */
export interface ReviewRevision {
  run: string;
  group: string;
  reviewerStep: string;
  implementationStep: string;
  /** Logical handoff round, independent of Attempt.round and retry count. */
  round: number;
  implementationSeq?: number;
}

export interface ReviewAssignment {
  familyMatrix?: true;
  audit?: ReviewAudit;
  protocol?: 'cases' | 'plan';
  diff?: { base: string; head: string };
  /** Prior closed IDs available for linking a newly discovered related defect. */
  closedIds?: string[];
  /** Daemon-issued origin of an early strategy assignment; never a review rejection. */
  progressRecovery?: { sourceSeq: number; decisionId: string };
  /** Assigned by the daemon at spawn; absent in older snapshots. */
  revision?: ReviewRevision;
  role: 'review' | 'implementation' | 'recovery';
  reviewerStep: string;
  findings: ReviewFinding[];
  requiredChecks: string[];
  verification?: VerificationPolicyV1;
  implementation?: ImplementationReport;
  strategy?: StrategyReport;
}

export const blocksReview = (finding: ReviewFinding): boolean => finding.severity !== 'minor';
