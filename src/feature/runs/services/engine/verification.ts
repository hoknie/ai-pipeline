import type { Event } from '../../machine/index.ts';
import type { RunState } from '../../types/index.ts';
import type { VerificationReportContext } from '../../types/verification/reports.ts';

/** Computes per-use facts, never a persisted permission to reuse old evidence. */
export interface VerificationPreflight {
  prepare(
    state: RunState,
    event: Event,
  ): Promise<
    | {
        context: VerificationReportContext;
        release(): void | Promise<void>;
      }
    | undefined
  >;
}
