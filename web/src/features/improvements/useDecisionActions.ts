import type {
  DecisionPreview,
  DecisionReceipt,
  ImprovementDecisionRequest,
  ImprovementDecisionConfirmation,
} from '../../../../src/presentation/ipc/contract/index.ts';
import type { ImprovementDecisionsApi } from '../../shared/api/catalog/improvementDecisionsApi.ts';
import type { useDecisionWork } from './useDecisionWork.ts';

type Pending = (ImprovementDecisionConfirmation & { id: string }) | null;
interface DecisionActionsState {
  target: Pick<DecisionPreview, 'repository' | 'proposalId'> | null;
  preview: DecisionPreview | null;
  pending: Pending;
  setReceipt: (receipt: DecisionReceipt | null) => void;
  setPending: (pending: Pending) => void;
  setHistoryError: (error: string) => void;
  refresh: (
    repository: string,
    proposalId: string,
    current: () => boolean,
  ) => Promise<DecisionReceipt[]>;
  run: ReturnType<typeof useDecisionWork>['run'];
}

/** Mutations share the target generation and lock owned by the decision card. */
export function useDecisionActions(api: ImprovementDecisionsApi, state: DecisionActionsState) {
  const { target, preview, pending, setReceipt, setPending, setHistoryError, refresh, run } = state;
  const request = (
    action: ImprovementDecisionRequest['action'],
    reason?: string,
    original?: DecisionReceipt,
  ) =>
    run(async (current) => {
      if (!preview || !target) return;
      setHistoryError('');
      setReceipt(null);
      const command = decisionRequest({ ...preview, ...target }, action, reason, original);
      const result = await api.improvementDecisionRequest(command);
      if ('id' in result) {
        if (current()) {
          setReceipt(result);
          setPending(null);
        }
        await refresh(target.repository, target.proposalId, current);
        return;
      }
      const confirmation = await api.improvementDecisionPending(result.confirmationId);
      if (current()) setPending({ ...confirmation, id: result.confirmationId });
    });
  const confirm = () =>
    run(async (current) => {
      if (!pending || !target) return;
      setHistoryError('');
      try {
        const saved = await api.improvementDecisionConfirm(pending.id);
        if (current()) setReceipt(saved);
      } finally {
        try {
          await refresh(target.repository, target.proposalId, current);
        } catch (failure) {
          if (current())
            setHistoryError(failure instanceof Error ? failure.message : String(failure));
        }
      }
      // Never optimistically mark accepted, and keep the same confirmation for response-loss replay.
    });
  return { request, confirm };
}

function decisionRequest(
  preview: DecisionPreview,
  action: ImprovementDecisionRequest['action'],
  reason?: string,
  original?: DecisionReceipt,
): ImprovementDecisionRequest {
  const binding = original ?? preview;
  return {
    action,
    repository: preview.repository,
    expectedRevision: binding.expectedRevision,
    previewDigest: binding.previewDigest,
    requestId: crypto.randomUUID(),
    ...(action === 'rollback' || action === 'reset'
      ? { decisionId: original!.id }
      : { proposalId: preview.proposalId }),
    ...(action === 'reject' && reason ? { reason } : {}),
  } as ImprovementDecisionRequest;
}
