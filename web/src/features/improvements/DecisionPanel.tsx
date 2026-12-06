import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ImprovementDecisionsApi } from '../../shared/api/catalog/improvementDecisionsApi.ts';
import { DecisionPreview } from './DecisionPreview.tsx';
import { DecisionHistory } from './DecisionHistory.tsx';
import { DecisionActions } from './DecisionActions.tsx';
import { useDecision } from './useDecision.ts';

export function DecisionPanel({
  api,
  confirmationId,
  repository: initialRepository = '',
  proposalId: initialProposal = '',
}: {
  api: ImprovementDecisionsApi;
  confirmationId?: string;
  repository?: string;
  proposalId?: string;
}) {
  const { t } = useTranslation();
  const decision = useDecision(api);
  const [repository, setRepository] = useState(initialRepository);
  const [proposal, setProposal] = useState(initialProposal);
  const targetMatches =
    Boolean(confirmationId) ||
    (decision.target?.repository === repository && decision.target?.proposalId === proposal);
  useEffect(() => {
    setRepository(initialRepository);
    setProposal(initialProposal);
    if (confirmationId) void decision.open(confirmationId);
    else if (initialRepository && initialProposal)
      void decision.load(initialRepository, initialProposal);
    // Load only when the external target changes, not on every state update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmationId, initialRepository, initialProposal]);
  return (
    <section aria-label={t('improvements.title')}>
      <h2>{t('improvements.title')}</h2>
      {!confirmationId && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void decision.load(repository, proposal);
          }}
        >
          <label>
            {t('improvements.repository')}
            <input value={repository} onChange={(e) => setRepository(e.target.value)} required />
          </label>
          <label>
            {t('improvements.proposal')}
            <input value={proposal} onChange={(e) => setProposal(e.target.value)} required />
          </label>
          <button disabled={decision.busy}>{t('improvements.preview')}</button>
        </form>
      )}
      {decision.busy && <p role="status">{t('improvements.applying')}</p>}
      {decision.error && <p role="alert">{decision.error}</p>}
      {decision.historyError && <p role="alert">{decision.historyError}</p>}
      {decision.preview && targetMatches && (
        <>
          <DecisionPreview
            preview={decision.preview}
            reverse={decision.pending?.request.action === 'rollback'}
          />
          <DecisionActions decision={decision} />
          <button
            disabled={decision.busy}
            onClick={() =>
              confirmationId
                ? void decision.open(confirmationId)
                : void decision.load(decision.target!.repository, decision.target!.proposalId)
            }
          >
            {t('improvements.refresh')}
          </button>
          <DecisionHistory
            history={decision.history}
            busy={decision.busy}
            onControl={(action, receipt) => void decision.request(action, undefined, receipt)}
          />
        </>
      )}
    </section>
  );
}
