/** Opaque daemon-authenticated input identity. Never contains raw invocation or secret inputs. */
export interface VerificationFingerprint {
  schemaVersion: 1;
  keyVersion: string | null;
  digest: string | null;
  complete: boolean;
  isolation: 'snapshot' | 'exclusive' | 'unknown';
  reasons: VerificationFingerprintReason[];
}

export type VerificationFingerprintReason =
  | 'key-unavailable'
  | 'dependencies-unknown'
  | 'isolation-unproven'
  | 'snapshot-unproven'
  | 'inputs-unreadable'
  | 'inputs-unstable'
  | 'unsupported-input'
  | 'schema-mismatch'
  | 'key-mismatch'
  | 'inputs-changed';

export interface VerificationFreshness {
  status: 'fresh' | 'stale' | 'unknown';
  reasons: VerificationFingerprintReason[];
}

/** Compare before/after, then after/current under a trusted consumption barrier. */
export function compareVerificationFingerprints(
  recorded: VerificationFingerprint,
  current: VerificationFingerprint,
): VerificationFreshness {
  if (recorded.schemaVersion !== 1 || current.schemaVersion !== 1)
    return { status: 'unknown', reasons: ['schema-mismatch'] };
  if (!recorded.keyVersion || !current.keyVersion || !recorded.digest || !current.digest)
    return { status: 'unknown', reasons: ['key-unavailable'] };
  if (recorded.keyVersion !== current.keyVersion)
    return { status: 'unknown', reasons: ['key-mismatch'] };
  if (recorded.digest !== current.digest) return { status: 'stale', reasons: ['inputs-changed'] };
  const reasons = [...new Set([...recorded.reasons, ...current.reasons])];
  if (recorded.isolation === 'unknown' || current.isolation === 'unknown')
    reasons.push('isolation-unproven');
  if (!recorded.complete || !current.complete || reasons.length > 0)
    return { status: 'unknown', reasons: [...new Set(reasons)] };
  return { status: 'fresh', reasons: [] };
}
