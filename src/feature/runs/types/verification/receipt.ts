import type { VerificationFingerprint } from './fingerprint.ts';

export interface VerificationScope {
  runId: string;
  groupId: string;
  stepId: string;
  unitId: string;
  attemptSeq: number;
  generation: number | null;
  revision: string;
  /** Accepted plan/unit identity; absent on legacy receipts. `revision` stays the catalog. */
  planRevision?: string;
  unitRevision?: string;
  inputRev: string;
  scope: 'target' | 'final';
}

export type VerificationStatus = 'running' | 'passed' | 'failed' | 'interrupted' | 'unknown';

/** Facts missing from an observation stay null, including boolean facts. */
export interface VerificationCompletion {
  /** Trusted structured diagnostic only; unknown formats remain absent. No stderr hashing. */
  failureFingerprint?: { parser: 1; digest: string } | null;
  eventId: string;
  endedAt: number;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean | null;
  cancelled: boolean | null;
  after: VerificationFingerprint | null;
  logRef: string | null;
  /** Integrity of the durable protected descriptor, not output stored in SQLite. */
  logDigest: string | null;
  logComplete: boolean;
}

export interface VerificationReceiptV1 extends VerificationScope {
  v: 1;
  id: string;
  checkId: string;
  definition: { source: string; revision: string };
  argv: string[];
  cwd: string;
  /** Canonical directory actually observed inside this attempt's worktree. */
  resolvedCwd: string;
  /** Accepted producer paths, bound at start without requiring them to survive exit.
   * Absent only in older receipts; never reconstructed from a later filesystem. */
  invocationPaths?: { worktree: string; cwd: string };
  before: VerificationFingerprint;
  /** Intent reference; only completion plus a durable seal makes it evidence. */
  logRef: string;
  startedAt: number;
  /** Durable admission. Missing on legacy daemon observations. */
  managed?: {
    key: string;
    deadline: number;
    ordinal: number;
    rerun?: { previousId: string; reason: string };
  };
  provenance: { channel: 'daemon'; invocationId: string; eventId: string };
  completion: VerificationCompletion | null;
  /** Durable claim of the exit event, written BEFORE sampling inputs or sealing logs.
   * A recovered claim cannot authorize a new exit-time sample. */
  observation?: VerificationObservation;
  /** Canonical P.6 accounting marker, including evidence omitted by retention. */
  observationAccounted?: boolean;
  status: VerificationStatus;
}

export interface VerificationObservation {
  facts: Omit<VerificationCompletion, 'after' | 'logRef' | 'logDigest' | 'logComplete'>;
  losses: string[];
}

export type VerificationStart = Omit<
  VerificationReceiptV1,
  'completion' | 'status' | 'observation' | 'observationAccounted'
>;

export function sameVerificationScope(a: VerificationScope, b: VerificationScope): boolean {
  return (
    a.runId === b.runId &&
    a.groupId === b.groupId &&
    a.stepId === b.stepId &&
    a.unitId === b.unitId &&
    a.attemptSeq === b.attemptSeq &&
    a.generation === b.generation &&
    a.revision === b.revision &&
    a.planRevision === b.planRevision &&
    a.unitRevision === b.unitRevision &&
    a.inputRev === b.inputRev &&
    a.scope === b.scope
  );
}

export function supersededVerificationReceipt(
  receipt: VerificationReceiptV1,
  receipts: readonly VerificationReceiptV1[],
): boolean {
  return receipts.some(
    (other) =>
      other.id !== receipt.id &&
      other.checkId === receipt.checkId &&
      sameVerificationScope(other, receipt) &&
      (other.managed?.rerun?.previousId === receipt.id ||
        (receipt.managed !== undefined &&
          other.managed?.key === receipt.managed.key &&
          other.managed.ordinal > receipt.managed.ordinal)),
  );
}

/** No log text, exit-code default or partial observation can manufacture success. */
export function classifyVerification(
  receipt: Pick<VerificationReceiptV1, 'startedAt'>,
  completion: VerificationCompletion | null,
  stableInputs: boolean,
): VerificationStatus {
  if (completion === null) return 'running';
  if (
    !Number.isFinite(receipt.startedAt) ||
    !Number.isFinite(completion.endedAt) ||
    completion.endedAt < receipt.startedAt
  )
    return 'unknown';
  if (completion.cancelled === true || completion.timedOut === true || completion.signal !== null)
    return 'interrupted';
  if (
    completion.exitCode !== null &&
    Number.isInteger(completion.exitCode) &&
    completion.exitCode > 0
  )
    return 'failed';
  if (
    completion.exitCode !== 0 ||
    completion.cancelled !== false ||
    completion.timedOut !== false ||
    !completion.logRef ||
    !completion.logDigest ||
    !completion.logComplete ||
    !stableInputs
  )
    return 'unknown';
  return 'passed';
}
