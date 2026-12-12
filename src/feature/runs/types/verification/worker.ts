import type { VerificationReceiptFreshness } from './freshness.ts';
import type { VerificationStatus } from './receipt.ts';
import type { CheckRerun } from './admission.ts';
import type { UnitScope } from '../unit/index.ts';

/** Worker-supplied request identity; execution context remains daemon-owned. */
export interface WorkerCheckRequest {
  token: string;
  singleUnit?: UnitScope | undefined;
  checkId: string;
  rerun?: CheckRerun;
}

export interface WorkerCheckResult {
  receiptId: string;
  status: VerificationStatus;
}
export interface WorkerCheckStatus extends WorkerCheckResult {
  freshness: VerificationReceiptFreshness;
  exitCode: number | null;
  signal: string | null;
  losses: string[];
  /** Bounded tails of persisted streams, after redaction; never the full process output. */
  summary: string;
  outputAvailable: boolean;
}
