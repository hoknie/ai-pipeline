import { useState } from 'react';
import type {
  DecisionPreview,
  DecisionReceipt,
  ImprovementDecisionConfirmation,
} from '../../../../src/presentation/ipc/contract/index.ts';
import type { ImprovementDecisionsApi } from '../../shared/api/catalog/improvementDecisionsApi.ts';
import { useDecisionWork } from './useDecisionWork.ts';
import { useDecisionActions } from './useDecisionActions.ts';

export function useDecision(api: ImprovementDecisionsApi) {
  // The authorized load target may have moved since a historical preview was saved.
  const [target, setTarget] = useState<Pick<DecisionPreview, 'repository' | 'proposalId'> | null>(
    null,
  );
  const [preview, setPreview] = useState<DecisionPreview | null>(null);
  const [history, setHistory] = useState<DecisionReceipt[]>([]);
  const [pending, setPending] = useState<(ImprovementDecisionConfirmation & { id: string }) | null>(
    null,
  );
  const [receipt, setReceipt] = useState<DecisionReceipt | null>(null);
  const [historyError, setHistoryError] = useState('');
  const { error, busy, run } = useDecisionWork();
  const refresh = async (repository: string, proposalId: string, current: () => boolean) => {
    const receipts = await api.improvementDecisionHistory(repository, proposalId);
    if (current()) setHistory(receipts);
    return receipts;
  };
  const select = (repository: string, proposalId: string, id?: string) =>
    run(async (current) => {
      setHistoryError('');
      setTarget(null);
      setPreview(null);
      setHistory([]);
      setReceipt(null);
      setPending(null);
      if (id) {
        const pending = await api.improvementDecisionPending(id);
        const history = await api.improvementDecisionHistory(
          pending.request.repository,
          pending.preview.proposalId,
        );
        if (!current()) return;
        setTarget({
          repository: pending.request.repository,
          proposalId: pending.preview.proposalId,
        });
        setHistory(history);
        setPending({ ...pending, id });
        setPreview(pending.preview);
        if (pending.receipt) setReceipt(pending.receipt);
      } else {
        const history = await api.improvementDecisionHistory(repository, proposalId);
        const preview =
          history[0]?.preview ?? (await api.improvementDecisionPreview(repository, proposalId));
        if (!current()) return;
        setTarget({ repository, proposalId });
        setHistory(history);
        setPreview(preview);
      }
    }, true);
  const load = (repository: string, proposalId: string) => select(repository, proposalId);
  const open = (id: string) => select('', '', id);
  const { request, confirm } = useDecisionActions(api, {
    target,
    preview,
    pending,
    setReceipt,
    setPending,
    setHistoryError,
    refresh,
    run,
  });
  return {
    target,
    preview,
    history,
    pending,
    receipt,
    error,
    historyError,
    busy,
    load,
    open,
    request,
    confirm,
  };
}
