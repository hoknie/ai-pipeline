import { createHash } from 'node:crypto';

/**
 * The run-probes experiment id of an intention, fixed before admission: the same string is the
 * id of the reserved plan and of the experiment file, so a restart or a repeated readiness event
 * binds to one experiment instead of paying twice. Lowercase alphanumeric, like a probe id.
 */
export function probeExperimentId(intentId: string): string {
  return `pr${createHash('sha256').update(intentId).digest('hex').slice(0, 12)}`;
}

/** Canonical JSON: array order matters, insertion order of object keys does not. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, canonical(entry)]),
    );
  }
  return value;
}

/**
 * The plan fingerprint an automatic admission is bound to: scope, source and both pinned
 * snapshots. A different content under the same id is a conflict, never a silent replacement.
 */
export function probePlanFingerprint(input: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(input)))
    .digest('hex');
}
