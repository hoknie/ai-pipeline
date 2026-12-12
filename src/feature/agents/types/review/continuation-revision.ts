import type { ContinuationEnvelope } from './continuation.ts';

/** Content comparison only, not authentication. UTF-8 JSON, length and two FNV-1a lanes. */
export function continuationContentRevision(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (const byte of bytes) {
    first = Math.imul(first ^ byte, 0x01000193) >>> 0;
    second = Math.imul(second ^ byte, 0x01000193) >>> 0;
  }
  return `content-v1:${bytes.length}:${first.toString(16).padStart(8, '0')}${second.toString(16).padStart(8, '0')}`;
}

/** Includes omitted sources: a changed source cannot masquerade as the originally rendered one. */
export function continuationRenderRevision(envelope: ContinuationEnvelope) {
  const { cursor: _privateCursor, ...provenance } = envelope.provenance;
  return {
    ...provenance,
    contentRevision: continuationContentRevision(envelope.records),
  };
}
