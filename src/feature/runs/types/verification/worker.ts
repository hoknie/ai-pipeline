import type { VerificationReceiptFreshness } from './freshness.ts';
import type { VerificationStatus } from './receipt.ts';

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
