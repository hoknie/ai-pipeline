import {
  compareVerificationFingerprints,
  type VerificationFingerprint,
  type VerificationFingerprintReason,
} from './fingerprint.ts';
import { classifyVerification, type VerificationReceiptV1 } from './receipt.ts';

export interface VerificationReceiptFreshness {
  status: 'fresh' | 'stale' | 'unknown';
  reasons: (
    | VerificationFingerprintReason
    | 'completion-missing'
    | 'observation-inconsistent'
    | 'current-inputs-unknown'
    | 'log-unverified'
    | 'inputs-incomplete'
    | 'accepted-unit-changed'
  )[];
}

/** Recomputed per use. Historical outcome is never rewritten by missing logs or later edits. */
export function verificationReceiptFreshness(
  receipt: VerificationReceiptV1,
  current: VerificationFingerprint | undefined,
  intactLogRefs: readonly string[],
): VerificationReceiptFreshness {
  const completion = receipt.completion;
  if (!completion) return { status: 'unknown', reasons: ['completion-missing'] };
  const interval = completion.after
    ? compareVerificationFingerprints(receipt.before, completion.after)
    : null;
  // The machine records unknown for successful commands whose inputs moved during execution.
  // Reproduce that classification before checking per-use freshness.
  if (classifyVerification(receipt, completion, interval?.status === 'fresh') !== receipt.status)
    return { status: 'unknown', reasons: ['observation-inconsistent'] };
  if (
    !completion.logComplete ||
    !completion.logDigest ||
    !completion.logRef ||
    completion.logRef !== receipt.logRef ||
    !intactLogRefs.includes(completion.logRef)
  )
    return { status: 'unknown', reasons: ['log-unverified'] };
  if (!current || !completion.after)
    return { status: 'unknown', reasons: ['current-inputs-unknown'] };
  if (!interval) return { status: 'unknown', reasons: ['current-inputs-unknown'] };
  const consumption = compareVerificationFingerprints(completion.after, current);
  return {
    status:
      interval.status === 'stale' || consumption.status === 'stale'
        ? 'stale'
        : interval.status === 'unknown' || consumption.status === 'unknown'
          ? 'unknown'
          : 'fresh',
    reasons: [
      ...new Set([
        ...interval.reasons,
        ...consumption.reasons,
        ...((interval.status === 'unknown' || consumption.status === 'unknown') &&
        interval.reasons.length + consumption.reasons.length === 0
          ? ['inputs-incomplete' as const]
          : []),
      ]),
    ],
  };
}
