/** Scope enumeration and source reconciliation live in the application composition. */
export interface ImprovementDiscoveryPort {
  scan(signal: AbortSignal): Promise<void>;
}
