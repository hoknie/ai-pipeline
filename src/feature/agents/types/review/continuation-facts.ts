/** Daemon observations, never worker claims or an authorization to advance a handoff. */
export interface ContinuationFacts {
  tree: {
    base: string;
    digest: string | null;
    changedPaths: string[];
    complete: boolean;
    reasons: string[];
  };
  checks: ContinuationCheckFact[];
}

export interface ContinuationCheckFact {
  receiptId: string;
  checkId: string;
  scope: {
    runId: string;
    groupId: string;
    stepId: string;
    unitId: string;
    attemptSeq: number;
    generation: number | null;
    revision: string;
    planRevision?: string;
    unitRevision?: string;
    inputRev: string;
    scope: 'target' | 'final';
  };
  outcome: 'running' | 'passed' | 'failed' | 'interrupted' | 'unknown';
  freshness: { status: 'fresh' | 'stale' | 'unknown'; reasons: string[] };
  exitCode: number | null;
  signal: string | null;
  losses: string[];
  /** Exact redacted saved tails, not a model paraphrase. */
  summary: string;
  outputAvailable: boolean;
  logs: { logRef: string; stream: 'stdout' | 'stderr'; offset: number; endOffset: number }[];
}
