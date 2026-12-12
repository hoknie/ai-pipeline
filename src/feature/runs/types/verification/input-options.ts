import type { VerificationFingerprint } from './fingerprint.ts';
import type { VerificationSnapshotWitness } from './snapshot.ts';

/** Trusted daemon observation inputs; never populated from a worker payload. */
export interface VerificationInputOptions {
  worktree: string;
  argv: readonly string[];
  cwd: string;
  invocationApproved: boolean;
  secretValues?: readonly string[];
  environment: Readonly<Record<string, string | null>>;
  configuration: Readonly<Record<string, string | null>>;
  checkCatalogRevision: string;
  planRevision: string;
  unitRevision?: string;
  inputRev?: string;
  toolchain: { schemaVersion: 1; resolvedExecutable: string; version: string; digest: string };
  dependenciesComplete: boolean;
  externalInputs: Readonly<Record<string, string | null>>;
  provenIgnoredOutputs: readonly string[];
  /** Proof covers collection AND execution/consumption, not endpoint equality. */
  isolation: VerificationFingerprint['isolation'];
  /** Required for snapshot isolation; retained by the trusted executor/input provider in memory. */
  snapshotWitness?: VerificationSnapshotWitness;
  key: { version: string; bytes: Uint8Array } | null;
}
