import { useRef } from 'react';
import type {
  DecisionPreview,
  DecisionReceipt,
  ImprovementDecisionRequest,
  ImprovementDecisionConfirmation,
} from '../../../../src/presentation/ipc/contract/index.ts';
import type { ImprovementDecisionsApi } from '../../shared/api/catalog/improvementDecisionsApi.ts';
import type { useDecisionWork } from './useDecisionWork.ts';
import { ApiError } from '../../shared/api/http.ts';

type Pending = (ImprovementDecisionConfirmation & { id: string }) | null;
interface DecisionActionsState {
  target: Pick<DecisionPreview, 'repository' | 'proposalId'> | null;
  preview: DecisionPreview | null;
  pending: Pending;
  history: DecisionReceipt[];
  requiresFreshPreview: boolean;
  setReceipt: (receipt: DecisionReceipt | null) => void;
  setPending: (pending: Pending) => void;
  invalidate: () => void;
  setHistoryError: (error: string) => void;
  refresh: (
    repository: string,
    proposalId: string,
    current: () => boolean,
    authoritative?: DecisionReceipt,
  ) => Promise<DecisionReceipt[]>;
  run: ReturnType<typeof useDecisionWork>['run'];
  onCommitted?: () => void;
}

/** Mutations share the target generation and lock owned by the decision card. */
export function useDecisionActions(api: ImprovementDecisionsApi, state: DecisionActionsState) {
  const { target, preview, pending, setReceipt, setPending, setHistoryError, refresh, run } = state;
  const notified = useRef<string | null>(null);
  const committed = (receipt: DecisionReceipt) => {
    setReceipt(receipt);
    if (notified.current === receipt.id) return;
    notified.current = receipt.id;
    state.onCommitted?.();
  };
  const request = (
    action: ImprovementDecisionRequest['action'],
    reason?: string,
    original?: DecisionReceipt,
  ) =>
    run(async (current) => {
      if (!preview || !target || state.requiresFreshPreview || pending) return;
      if (!requestAuthorized(state.history, action, original)) return;
      setHistoryError('');
      setReceipt(null);
      const command = decisionRequest({ ...preview, ...target }, action, reason, original);
      let result;
      try {
        result = await api.improvementDecisionRequest(command);
      } catch (error) {
        if (error instanceof ApiError && error.status === 409 && current()) state.invalidate();
        throw error;
      }
      if ('id' in result) {
        if (current()) {
          committed(result);
          setPending(null);
        }
        try {
          await refresh(target.repository, target.proposalId, current, result);
        } catch (error) {
          if (current()) setHistoryError(error instanceof Error ? error.message : String(error));
        }
        return;
      }
      const confirmation = await api.improvementDecisionPending(result.confirmationId);
      if (current()) setPending({ ...confirmation, id: result.confirmationId });
    });
  const confirm = () =>
    run(async (current) => {
      if (!pending || !target || state.requiresFreshPreview) return;
      if (!confirmationAuthorized(state.history, pending.request)) return;
      setHistoryError('');
      let failure: unknown;
      let confirmed: DecisionReceipt | undefined;
      try {
        const saved = await api.improvementDecisionConfirm(pending.id);
        if (current()) {
          committed(saved);
          setPending(null);
          confirmed = saved;
        }
      } catch (error) {
        failure = error;
      }
      try {
        const receipts = await refresh(target.repository, target.proposalId, current, confirmed);
        if (confirmed) return;
        const saved = receipts.find((receipt) => matchesRequest(receipt, pending.request));
        if (saved && current()) {
          committed(saved);
          setPending(null);
          return;
        }
      } catch (error) {
        if (current()) setHistoryError(error instanceof Error ? error.message : String(error));
      }
      if (failure instanceof ApiError && failure.status === 409 && current()) state.invalidate();
      // An unknown outcome retains the exact confirmation for safe idempotent replay.
      if (failure) throw failure;
    });
  return { request, confirm };
}

export function controlAuthorized(history: DecisionReceipt[], action: string, id?: string) {
  if (action !== 'rollback' && action !== 'reset') return false;
  const source = history.find((receipt) => receipt.id === id);
  return (
    Boolean(source?.authorizedActions?.[action]) &&
    !history.some((receipt) => receipt.action === action && receipt.decisionId === id)
  );
}

export function confirmationAuthorized(
  history: DecisionReceipt[],
  request: ImprovementDecisionRequest,
) {
  return 'decisionId' in request
    ? controlAuthorized(history, request.action, request.decisionId)
    : !history.some(
        (item) =>
          (item.action === 'accept' || item.action === 'reject') && !matchesRequest(item, request),
      );
}

function requestAuthorized(history: DecisionReceipt[], action: string, original?: DecisionReceipt) {
  return action === 'rollback' || action === 'reset'
    ? controlAuthorized(history, action, original?.id)
    : !history.some((item) => item.action === 'accept' || item.action === 'reject');
}

export function matchesRequest(receipt: DecisionReceipt, request: ImprovementDecisionRequest) {
  return (
    receipt.requestId === request.requestId &&
    receipt.action === request.action &&
    receipt.expectedRevision === request.expectedRevision &&
    receipt.previewDigest === request.previewDigest &&
    ('decisionId' in request
      ? receipt.decisionId === request.decisionId
      : receipt.proposalId === request.proposalId)
  );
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
