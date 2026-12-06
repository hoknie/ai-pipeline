import { useState } from 'react';
import type {
  DecisionPreview,
  DecisionReceipt,
  ImprovementDecisionConfirmation,
} from '../../../../src/presentation/ipc/contract/index.ts';
import type { ImprovementDecisionsApi } from '../../shared/api/catalog/improvementDecisionsApi.ts';
import { ApiError } from '../../shared/api/http.ts';
import type { useDecisionWork } from './useDecisionWork.ts';
import { matchesRequest } from './useDecisionActions.ts';

type Target = Pick<DecisionPreview, 'repository' | 'proposalId'>;
type Pending = ImprovementDecisionConfirmation & { id: string };

export function useDecisionSelection(
  api: ImprovementDecisionsApi,
  run: ReturnType<typeof useDecisionWork>['run'],
) {
  const state = useSelectionState();
  const select = (repository: string, proposalId: string, id?: string) =>
    run((current) => selectDecision(api, state, repository, proposalId, id, current), true);
  return { ...state, select };
}

function useSelectionState() {
  const [confirmationId, setConfirmationId] = useState<string>();
  const [target, setTarget] = useState<Target | null>(null);
  const [preview, setPreview] = useState<DecisionPreview | null>(null);
  const [history, setHistory] = useState<DecisionReceipt[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [receipt, setReceipt] = useState<DecisionReceipt | null>(null);
  const [historyError, setHistoryError] = useState('');
  const [requiresFreshPreview, setRequiresFreshPreview] = useState(false);
  return {
    confirmationId,
    setConfirmationId,
    target,
    preview,
    history,
    pending,
    receipt,
    historyError,
    requiresFreshPreview,
    setTarget,
    setPreview,
    setHistory,
    setPending,
    setReceipt,
    setHistoryError,
    setRequiresFreshPreview,
  };
}

async function selectDecision(
  api: ImprovementDecisionsApi,
  state: ReturnType<typeof useSelectionState>,
  repository: string,
  proposalId: string,
  id: string | undefined,
  current: () => boolean,
) {
  const {
    target,
    receipt,
    requiresFreshPreview,
    setTarget,
    setPreview,
    setHistory,
    setReceipt,
    setPending,
    setRequiresFreshPreview,
  } = state;
  try {
    const fresh = requiresFreshPreview;
    resetSelection(state, repository, proposalId, id);
    if (id) {
      const pending = await api.improvementDecisionPending(id);
      if (!current()) return;
      if (
        target?.repository !== pending.request.repository ||
        target.proposalId !== pending.preview.proposalId
      ) {
        setTarget(null);
        setReceipt(null);
      }
      const loaded = await api.improvementDecisionHistory(
        pending.request.repository,
        pending.preview.proposalId,
      );
      if (!current()) return;
      const history = retainReceipt(
        loaded,
        target?.repository === pending.request.repository &&
          target.proposalId === pending.preview.proposalId
          ? receipt
          : null,
      );
      setTarget({
        repository: pending.request.repository,
        proposalId: pending.preview.proposalId,
      });
      setHistory(history);
      const saved =
        pending.receipt ?? history.find((item) => matchesRequest(item, pending.request));
      setPending(saved ? null : { ...pending, id });
      setPreview(pending.preview);
      if (saved) setReceipt(saved);
      setRequiresFreshPreview(false);
    } else {
      const loaded = await api.improvementDecisionHistory(repository, proposalId);
      if (!current()) return;
      const known =
        target?.repository === repository && target.proposalId === proposalId ? receipt : null;
      const history = retainReceipt(loaded, known);
      const preview =
        (!fresh && history[0]?.preview) ||
        (await api.improvementDecisionPreview(repository, proposalId));
      if (!current()) return;
      setTarget({ repository, proposalId });
      setHistory(history);
      setReceipt(known);
      setPreview(preview);
      setRequiresFreshPreview(false);
    }
  } catch (error) {
    if (current()) clearDeniedSelection(state, error);
    throw error;
  }
}

function clearDeniedSelection(state: ReturnType<typeof useSelectionState>, error: unknown) {
  if (!(error instanceof ApiError) || ![401, 403, 404].includes(error.status)) return;
  state.setTarget(null);
  state.setPreview(null);
  state.setHistory([]);
  state.setReceipt(null);
  state.setPending(null);
}

function resetSelection(
  state: ReturnType<typeof useSelectionState>,
  repository: string,
  proposalId: string,
  id?: string,
) {
  const same = id
    ? state.confirmationId === id
    : state.target?.repository === repository && state.target.proposalId === proposalId;
  state.setConfirmationId(id ?? (same ? state.confirmationId : undefined));
  state.setTarget(
    same ? state.target : !id && state.requiresFreshPreview ? { repository, proposalId } : null,
  );
  state.setHistoryError('');
  state.setPreview(null);
  state.setHistory([]);
  if (!same) {
    state.setReceipt(null);
    state.setRequiresFreshPreview(false);
  }
  state.setPending(null);
}

function retainReceipt(history: DecisionReceipt[], receipt: DecisionReceipt | null) {
  return !receipt || history.some((item) => item.id === receipt.id)
    ? history
    : [...history, { ...receipt, authorizedActions: undefined }].sort(
        (left, right) => right.at - left.at,
      );
}
