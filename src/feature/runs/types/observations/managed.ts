import type { VerificationStatus } from '../verification/receipt.ts';

export type ManagedAction = 'pause' | 'continue' | 'cancel' | 'rerun' | 'strategy';

export const MANAGED_CONTINUATION_STOP_CODES = [
  'max_continuations',
  'tokens_unknown',
  'session_mismatch',
  'unit_tokens',
  'step_tokens',
  'unit_wall',
  'step_wall',
  'unit_agent',
  'step_agent',
  'attempt_timeout',
  'max_escalations_unit',
  'max_escalations_step',
  'escalation_start_unknown',
  'timeout',
  'interrupted',
] as const;

export type ManagedReasonCode =
  | 'awaiting-writer-exit'
  | 'awaiting-runtime-exit'
  | 'ready_to_continue'
  | (typeof MANAGED_CONTINUATION_STOP_CODES)[number];

export interface ManagedUnitView {
  id: string;
  goal: string | null;
  criteria: string[];
  status: string;
  reason?: string;
  handoff: { seq: number; revision: string; receiptIds: string[]; paths: string[] | null } | null;
}

export interface ManagedCheckView {
  id: string;
  checkId: string;
  attempt: number;
  scope: 'target' | 'final';
  outcome: VerificationStatus;
  freshness: 'fresh' | 'stale' | 'unknown';
  log: 'available' | 'unavailable';
  /** Eligible in this state; mutation still requires permission, CAS and admission. */
  rerunnable: boolean;
}

export interface ManagedLiveDiffView {
  /** Unix milliseconds when this best-effort worktree read finished. */
  readAt: number;
  /** Each layer counts distinct paths; total is their union. Null means unknown, not clean. */
  counts: { total: number; staged: number; unstaged: number; untracked: number } | null;
}

export interface ManagedStepView {
  revision: number;
  planRevision: string | null;
  step: string;
  phase: 'awaiting-plan' | 'active' | 'complete' | 'unknown';
  /** Explicit attempt address; current state and actions do not apply to this view. */
  historical?: true;
  finalGate?: 'pending' | 'running' | 'failed' | 'passed' | 'unknown';
  status: string;
  /** Optional localizable cause; never inferred from the text of a question or diagnostic. */
  reasonCode?: ManagedReasonCode;
  /** Verbatim question/diagnostic, or a readable fallback for an unlocalized system cause. */
  reason: string | null;
  /** The retired attempt is evidence for the failure, not the reason the live step is waiting. */
  previousFailure?: { seq: number; reason: string };
  units: ManagedUnitView[];
  /** Omitted on historical attempts and when the selected step does not own the current tree. */
  liveDiff?: ManagedLiveDiffView;
  currentUnitId: string | null;
  /** A report remains a claim; only accepted handoff or receipts are evidence. */
  claim: { summary: string; accepted: boolean } | null;
  checks: ManagedCheckView[];
  time: {
    wallMs: number | null;
    activeMs: number | null;
    queueMs: number | null;
    pausedMs: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
  };
  budget: {
    attempts: number | null;
    wallMs: number | null;
    agentMs: number | null;
    tokens: number | null;
  };
  actions: ManagedAction[];
}
