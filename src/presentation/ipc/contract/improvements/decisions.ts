import { z } from 'zod';
import type {
  DecisionPreview as PrivatePreview,
  DecisionReceipt as PrivateReceipt,
} from '../../../../feature/improvements/types/index.ts';

const text = z.string().min(1).max(4096);
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const improvementDecisionActionSchema = z.enum(['accept', 'reject', 'rollback', 'reset']);
export const improvementDecisionPreviewSchema = z.strictObject({
  repository: text,
  proposalId: text,
});
export const improvementDecisionHistorySchema = z.strictObject({
  repository: text,
  proposalId: text,
});
const binding = {
  repository: text,
  expectedRevision: revision,
  previewDigest: text,
  requestId: text,
};
export const improvementDecisionRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...binding, action: z.literal('accept'), proposalId: text }),
  z.strictObject({
    ...binding,
    action: z.literal('reject'),
    proposalId: text,
    reason: text.optional(),
  }),
  z.strictObject({ ...binding, action: z.literal('rollback'), decisionId: text }),
  z.strictObject({ ...binding, action: z.literal('reset'), decisionId: text }),
]);
/** A session secret is injected by the protected web adapter, never accepted in decision JSON. */
export const improvementDecisionLocalProofSchema = z.strictObject({
  sessionId: text,
  expiresAt: revision,
  signature: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ImprovementDecisionLocalProof = z.infer<typeof improvementDecisionLocalProofSchema>;
export const improvementDecisionConfirmSchema = z.union([
  z.strictObject({
    confirmationId: text,
    session: z.string().min(1).max(512),
    localProof: improvementDecisionLocalProofSchema,
  }),
  z.strictObject({ confirmationId: text, localProof: improvementDecisionLocalProofSchema }),
]);
export const improvementDecisionPendingSchema = z.strictObject({ confirmationId: text });
export type ImprovementDecisionRequest = z.infer<typeof improvementDecisionRequestSchema>;
/** In-process capability only: never serialized into a transport response. */
export interface ImprovementDecisionPanelAuthority {
  confirm(
    request: ImprovementDecisionRequest,
    sessionId: string,
    expiresAt: number,
    pipeline: string,
  ): Promise<ImprovementDecisionLocalProof>;
}
export interface ImprovementDecisionPending {
  status: 'confirmation_required';
  request: ImprovementDecisionRequest;
  confirmationPath: string;
  confirmationId: string;
  expiresAt: number;
}
export interface ImprovementDecisionConfirmation {
  receipt?: DecisionReceipt;
  request: ImprovementDecisionRequest;
  expiresAt: number;
  preview: DecisionPreview;
  staleReason?: string;
}
/** Transport projections never contain full configuration snapshots or publication trees. */
export type DecisionPreview = Pick<
  PrivatePreview,
  | 'repository'
  | 'pipeline'
  | 'step'
  | 'file'
  | 'sourceKind'
  | 'before'
  | 'after'
  | 'proposalId'
  | 'improvementId'
  | 'expectedRevision'
  | 'previewDigest'
  | 'evidence'
  | 'comparisonRef'
  | 'rejectionOnly'
  | 'staleReason'
> & { diff: string | null };
export type DecisionReceipt = Omit<PrivateReceipt, 'preview' | 'publication'> & {
  preview: DecisionPreview;
  publication?: { diff: string };
  authorizedActions?: { rollback: boolean; reset: boolean };
};
