import type {
  DecisionPreview,
  DecisionReceipt,
} from '../../../../feature/improvements/types/index.ts';
import type {
  DecisionPreview as PreviewView,
  DecisionReceipt as ReceiptView,
} from '../../contract/index.ts';
import type { IpcContext } from '../types.ts';
import { canActOnImprovement } from './access.ts';

/** Allowlist rather than rest/spread: future private publication fields stay private. */
export function decisionPreviewView(value: DecisionPreview): PreviewView {
  return {
    repository: value.repository,
    pipeline: value.pipeline,
    step: value.step,
    file: value.file,
    sourceKind: value.sourceKind,
    before: value.before,
    after: value.after,
    // Legacy rejection-only previews may contain an unchecked internal candidate splice.
    diff: value.rejectionOnly ? null : value.diff,
    proposalId: value.proposalId,
    improvementId: value.improvementId,
    expectedRevision: value.expectedRevision,
    previewDigest: value.previewDigest,
    evidence: [...value.evidence],
    comparisonRef: value.comparisonRef,
    ...(value.rejectionOnly ? { rejectionOnly: true } : {}),
    ...(value.staleReason ? { staleReason: value.staleReason } : {}),
  };
}

export function decisionReceiptView(
  value: DecisionReceipt,
  context?: IpcContext,
  repository = value.preview.repository,
): ReceiptView {
  const canWrite =
    context !== undefined &&
    canActOnImprovement(repository, value.preview.pipeline, 'config.write', context);
  return {
    id: value.id,
    action: value.action,
    actor: value.actor,
    at: value.at,
    requestId: value.requestId,
    proposalId: value.proposalId,
    improvementId: value.improvementId,
    expectedRevision: value.expectedRevision,
    previewDigest: value.previewDigest,
    preview: decisionPreviewView(value.preview),
    ...(value.reason !== undefined ? { reason: value.reason } : {}),
    ...(value.decisionId !== undefined ? { decisionId: value.decisionId } : {}),
    ...(value.publication ? { publication: { diff: value.publication.diff } } : {}),
    authorizedActions: {
      rollback: canWrite && value.action === 'accept',
      reset: canWrite && value.action === 'reject',
    },
  };
}
