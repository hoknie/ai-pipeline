export type VerificationLogStream = 'stdout' | 'stderr';
export interface VerificationLogScope {
  runId: string;
  groupId: string;
  stepId: string;
  unitId: string;
  attemptSeq: number;
  generation: number | null;
  invocationId: string;
}
export interface VerificationLogStreamInfo {
  receivedBytes: number;
  storedBytes: number;
  digest: string;
}
export interface VerificationLogDescriptor {
  v: 1;
  logRef: string;
  scope: VerificationLogScope;
  streams: Record<VerificationLogStream, VerificationLogStreamInfo>;
  complete: boolean;
  losses: string[];
  /** Daemon nonce binding publication to one exit-time observation, absent on older seals. */
  observationNonce?: string;
}
export interface VerificationLogPage {
  logRef: string;
  stream: VerificationLogStream;
  offset: number;
  nextOffset: number;
  eof: boolean;
  base64: string;
  complete: boolean;
  losses: string[];
}
export const VERIFICATION_LOG_PAGE_MAX = 64 * 1024;

/** Only bounded public loss codes may enter durable metadata, never producer diagnostics. */
export function verificationLogLosses(losses: readonly string[]): string[] {
  const codes = new Set(['overflow', 'redaction-unsafe', 'stream-loss', 'integrity-unavailable']);
  return [...new Set(losses.map((loss) => (codes.has(loss) ? loss : 'stream-loss')))];
}
