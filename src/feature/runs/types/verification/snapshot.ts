/** Ephemeral daemon-owned evidence. Never serialize into receipts or reconstruct after restart. */
export interface VerificationSnapshotWitness {
  readonly id: string;
  readonly facts: readonly unknown[];
  readonly files: readonly {
    readonly path: string;
    readonly mode: number;
    readonly digest: string;
  }[];
  /** Exact complete tracked tree expected after the daemon's add -A and forced includes. */
  readonly submittedPaths: readonly string[];
}
