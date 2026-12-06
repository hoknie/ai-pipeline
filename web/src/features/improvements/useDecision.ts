import type { ImprovementDecisionsApi } from '../../shared/api/catalog/improvementDecisionsApi.ts';
import { useDecisionWork } from './useDecisionWork.ts';
import { useDecisionActions } from './useDecisionActions.ts';
import { useDecisionSelection } from './useDecisionSelection.ts';
import { useDecisionHistory } from './useDecisionHistory.ts';

export function useDecision(api: ImprovementDecisionsApi, onCommitted?: () => void) {
  const { error, busy, run } = useDecisionWork();
  const selection = useDecisionSelection(api, run);
  const {
    target,
    preview,
    history,
    pending,
    receipt,
    historyError,
    requiresFreshPreview,
    setReceipt,
    setPending,
    setHistoryError,
    select,
  } = selection;
  const { refresh, live, invalidate } = useDecisionHistory(api, selection, run);
  const load = (repository: string, proposalId: string) => select(repository, proposalId);
  const open = (id: string) => select('', '', id);
  const reload = (id: string | undefined, repository: string, proposalId: string) =>
    id && !requiresFreshPreview
      ? open(id)
      : load(target?.repository ?? repository, target?.proposalId ?? proposalId);
  const { request, confirm } = useDecisionActions(api, {
    target,
    preview,
    pending,
    history,
    requiresFreshPreview,
    setReceipt,
    setPending,
    invalidate,
    setHistoryError,
    refresh,
    run,
    onCommitted,
  });
  return {
    confirmationId: selection.confirmationId,
    target,
    preview,
    history,
    pending,
    receipt,
    requiresFreshPreview,
    error,
    historyError,
    busy,
    load,
    open,
    reload,
    live,
    request,
    confirm,
  };
}
