import type { ImprovementReason, ImprovementScope } from '../types/index.ts';

/** Wired to the shared run admission service by the composition root. */
export interface ImprovementAdmissionPort {
  reserve(
    request: ImprovementScope & {
      improvementId: string;
      operationId: string;
      policyRevision: string;
      /** Fresh authorization is separate from the immutable admission identity. */
      authorizationRevision?: string;
      changeKind?: 'additional_prompt' | 'skill_reference';
      rootRunId: string;
      planFingerprint: string;
      runs: number;
    },
  ): Promise<
    { admitted: true; admissionId: string } | { admitted: false; reason: ImprovementReason }
  >;
  /** Release concurrency only; the admitted plan still counts against window/root quotas. */
  release?(operationId: string): Promise<void>;
}
