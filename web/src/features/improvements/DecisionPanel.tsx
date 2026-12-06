import { useTranslation } from 'react-i18next';
import type { ImprovementDecisionsApi } from '../../shared/api/catalog/improvementDecisionsApi.ts';
import { DecisionPreview } from './DecisionPreview.tsx';
import { DecisionHistory } from './DecisionHistory.tsx';
import { DecisionActions } from './DecisionActions.tsx';
import { useDecision } from './useDecision.ts';
import { useDecisionTarget } from './useDecisionTarget.ts';

interface DecisionPanelProps {
  api: ImprovementDecisionsApi;
  confirmationId?: string;
  repository?: string;
  proposalId?: string;
  embedded?: boolean;
  acceptanceBlocked?: string;
  allowReject?: boolean;
  allowRollback?: boolean;
  allowReset?: boolean;
  refreshKey?: number;
  onCommitted?: () => void;
}

export function DecisionPanel({
  api,
  confirmationId,
  repository: initialRepository = '',
  proposalId: initialProposal = '',
  embedded = false,
  acceptanceBlocked,
  allowReject,
  allowRollback = true,
  allowReset = true,
  refreshKey,
  onCommitted,
}: DecisionPanelProps) {
  const { t } = useTranslation();
  const decision = useDecision(api, onCommitted);
  const { repository, setRepository, proposal, setProposal, targetMatches } = useDecisionTarget(
    decision,
    initialRepository,
    initialProposal,
    confirmationId,
    refreshKey,
  );
  return (
    <section aria-label={t('improvements.title')}>
      <h2>{t('improvements.title')}</h2>
      {!confirmationId && !embedded && (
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
      {(confirmationId || (repository && proposal && (!decision.target || targetMatches))) && (
        <button
          disabled={decision.busy}
          onClick={() => void decision.reload(confirmationId, repository, proposal)}
        >
          {t('improvements.refresh')}
        </button>
      )}
      {decision.preview && targetMatches && (
        <>
          <DecisionPreview
            preview={decision.preview}
            reverse={decision.pending?.request.action === 'rollback'}
          />
          <DecisionActions
            decision={decision}
            acceptanceBlocked={acceptanceBlocked}
            allowReject={allowReject}
            allowRollback={allowRollback}
            allowReset={allowReset}
          />
          <DecisionHistory
            history={decision.history}
            busy={decision.busy || decision.requiresFreshPreview || Boolean(decision.historyError)}
            allowRollback={allowRollback}
            allowReset={allowReset}
            onControl={(action, receipt) => void decision.request(action, undefined, receipt)}
          />
        </>
      )}
    </section>
  );
}
