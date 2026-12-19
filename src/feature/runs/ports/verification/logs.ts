import type {
  VerificationLogDescriptor,
  VerificationLogPage,
  VerificationLogScope,
  VerificationLogStream,
} from '../../types/verification/logs.ts';

/** Trusted daemon API only. Never expose the writer through worker IPC/MCP. */
export interface VerificationLogsPort {
  begin(
    scope: VerificationLogScope,
    options: {
      secrets: readonly string[];
      redactionSafe: boolean;
    },
  ): Promise<string>;
  /** Release an unused allocation when admission never committed. */
  discardUnused(logRef: string): void;
  append(logRef: string, stream: VerificationLogStream, bytes: Uint8Array): Promise<void>;
  seal(
    logRef: string,
    losses?: readonly string[],
    observationNonce?: string,
  ): Promise<VerificationLogDescriptor>;
  verify(descriptor: VerificationLogDescriptor): Promise<boolean>;
  /** Daemon-only descriptor lookup for receipt integrity checks, never a transport read. */
  inspect(scope: VerificationLogScope, logRef: string): Promise<VerificationLogDescriptor>;
  /** Coordinate with all persisted runs, not just runs currently cached in memory. */
  sweep(runIds: readonly string[], reachableLogRefs?: readonly string[]): Promise<void>;
  metadata(
    subject: string,
    scope: VerificationLogScope,
    logRef: string,
  ): Promise<VerificationLogDescriptor>;
  page(
    subject: string,
    scope: VerificationLogScope,
    logRef: string,
    stream: VerificationLogStream,
    offset: number,
    limit: number,
  ): Promise<VerificationLogPage>;
}
