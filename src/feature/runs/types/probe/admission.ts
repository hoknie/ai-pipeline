/** Additional ceilings only narrow the fixed B.3 limits. */
export interface ProbeAdmissionPolicy {
  globalWindowRuns?: number;
  projectWindowRuns?: number;
  rootRuns?: number;
  planRuns?: number;
  /** Active reservations (one entire plan or one standalone probe per slot). */
  globalConcurrency?: number;
  projectConcurrency?: number;
}

export interface ProbeAdmissionOptions {
  operation?: 'manual' | 'automatic';
  /** Stable digest of the entire plan, including its baseline. */
  fingerprint?: string;
  limits?: ProbeAdmissionPolicy;
}
