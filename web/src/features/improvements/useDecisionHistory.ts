import type { ImprovementDecisionsApi } from '../../shared/api/catalog/improvementDecisionsApi.ts';
import { ApiError } from '../../shared/api/http.ts';
import { controlAuthorized, matchesRequest } from './useDecisionActions.ts';
import type { useDecisionSelection } from './useDecisionSelection.ts';
import type { useDecisionWork } from './useDecisionWork.ts';

type Selection = ReturnType<typeof useDecisionSelection>;

export function useDecisionHistory(
  api: ImprovementDecisionsApi,
  state: Selection,
  run: ReturnType<typeof useDecisionWork>['run'],
) {
  const { target, pending, requiresFreshPreview, setPending, setReceipt, setPreview } = state;
  const invalidate = () => {
    setPending(null);
    state.setRequiresFreshPreview(true);
  };
  const refresh = historyRefresh(api, state, invalidate);
  const live = async () => {
    if (!target) return;
    await run(async (current) => {
      let receipts;
      try {
        receipts = await refresh(target.repository, target.proposalId, current);
        if (!current()) return;
      } catch (error) {
        if (current()) {
          invalidate();
          clearDenied(state, error);
        }
        throw error;
      }
      if (pending) {
        const saved = receipts.find((item) => matchesRequest(item, pending.request));
        if (saved && current()) {
          setReceipt(saved);
          setPending(null);
        } else if (
          current() &&
          ('decisionId' in pending.request
            ? !controlAuthorized(receipts, pending.request.action, pending.request.decisionId)
            : receipts.some((item) => item.action === 'accept' || item.action === 'reject'))
        )
          invalidate();
      }
      // Live history never rebinds the preview to which consent was given.
      if (pending || requiresFreshPreview) return;
      try {
        const latest =
          receipts[0]?.preview ??
          (await api.improvementDecisionPreview(target.repository, target.proposalId));
        if (current()) setPreview(latest);
      } catch (error) {
        if (current()) {
          invalidate();
          clearDenied(state, error);
        }
        throw error;
      }
    });
  };
  return { refresh, live, invalidate };
}

function historyRefresh(api: ImprovementDecisionsApi, state: Selection, invalidate: () => void) {
  return async (
    repository: string,
    proposalId: string,
    current: () => boolean,
    authoritative = state.receipt,
  ) => {
    try {
      let receipts = await api.improvementDecisionHistory(repository, proposalId);
      if (authoritative && !receipts.some((item) => item.id === authoritative.id)) {
        receipts = [...receipts, { ...authoritative, authorizedActions: undefined }].sort(
          (left, right) => right.at - left.at,
        );
      }
      if (current()) {
        state.setHistory(receipts);
        state.setHistoryError('');
      }
      return receipts;
    } catch (error) {
      if (current()) {
        state.setHistory([]);
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
          invalidate();
          clearDenied(state, error);
        }
      }
      throw error;
    }
  };
}

function clearDenied(state: Selection, error: unknown) {
  if (!(error instanceof ApiError) || ![401, 403, 404].includes(error.status)) return;
  state.setHistory([]);
  state.setPreview(null);
  state.setReceipt(null);
}
