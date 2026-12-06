import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { useDecision } from './useDecision.ts';

export function DecisionActions({ decision }: { decision: ReturnType<typeof useDecision> }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  return (
    <>
      {!decision.pending &&
        !decision.history.some((item) => item.action === 'accept' || item.action === 'reject') && (
          <>
            <label>
              {t('improvements.reason')}
              <textarea value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
            <button
              disabled={
                decision.busy ||
                decision.preview?.rejectionOnly ||
                Boolean(decision.preview?.staleReason)
              }
              onClick={() => void decision.request('accept')}
            >
              {t('improvements.accept')}
            </button>
            <button
              disabled={decision.busy}
              onClick={() => void decision.request('reject', reason)}
            >
              {t('improvements.reject')}
            </button>
          </>
        )}
      {decision.pending && (
        <section>
          <h3>
            {t('improvements.confirmTitle', {
              action: t(`improvements.${decision.pending.request.action}`),
            })}
          </h3>
          <p>{t('improvements.sessionRequired')}</p>
          <p>{new Date(decision.pending.expiresAt).toLocaleString()}</p>
          {'reason' in decision.pending.request && <p>{decision.pending.request.reason}</p>}
          {decision.pending.staleReason && <p role="alert">{decision.pending.staleReason}</p>}
          <button
            disabled={
              decision.busy ||
              (decision.pending.request.action === 'accept' &&
                Boolean(
                  decision.pending.staleReason ||
                  decision.pending.preview.rejectionOnly ||
                  decision.pending.preview.staleReason,
                ))
            }
            onClick={() => void decision.confirm()}
          >
            {t('improvements.confirm')}
          </button>
        </section>
      )}
      {decision.receipt && (
        <p role="status">
          {t('improvements.receipt')}: {decision.receipt.id} —{' '}
          {t(`improvements.${decision.receipt.action}`)}
        </p>
      )}
    </>
  );
}
