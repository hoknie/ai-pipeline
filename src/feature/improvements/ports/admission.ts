import type { ImprovementReason, ImprovementScope } from '../types/index.ts';

/** Wired to the shared run admission service by the composition root. */
export interface ImprovementAdmissionPort {
  reserve(
    request: ImprovementScope & {
      improvementId: string;
      operationId: string;
      policyRevision: string;
      rootRunId: string;
      planFingerprint: string;
      runs: number;
    },
  ): Promise<
    { admitted: true; admissionId: string } | { admitted: false; reason: ImprovementReason }
  >;
}
