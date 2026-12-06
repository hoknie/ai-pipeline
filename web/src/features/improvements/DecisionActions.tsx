import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { useDecision } from './useDecision.ts';
import { confirmationAuthorized } from './useDecisionActions.ts';

export function DecisionActions({
  decision,
  acceptanceBlocked,
  allowReject = true,
  allowRollback = false,
  allowReset = false,
}: {
  decision: ReturnType<typeof useDecision>;
  acceptanceBlocked?: string;
  allowReject?: boolean;
  allowRollback?: boolean;
  allowReset?: boolean;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  return (
    <>
      {acceptanceBlocked && <p role="alert">{acceptanceBlocked}</p>}
      {!decision.pending &&
        !decision.requiresFreshPreview &&
        !decision.receipt &&
        !decision.history.some((item) => item.action === 'accept' || item.action === 'reject') && (
          <>
            {allowReject && (
              <label>
                {t('improvements.reason')}
                <textarea value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
            )}
            <button
              disabled={
                decision.busy ||
                Boolean(acceptanceBlocked) ||
                decision.preview?.rejectionOnly ||
                Boolean(decision.preview?.staleReason)
              }
              onClick={() => void decision.request('accept')}
            >
              {t('improvements.accept')}
            </button>
            {allowReject && (
              <button
                disabled={decision.busy}
                onClick={() => void decision.request('reject', reason)}
              >
                {t('improvements.reject')}
              </button>
            )}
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
              confirmationBlocked(decision, acceptanceBlocked, {
                allowReject,
                allowRollback,
                allowReset,
              })
            }
            onClick={() => void decision.confirm()}
          >
            {t('improvements.confirm')}
          </button>
        </section>
      )}
      <ReceiptStatus receipt={decision.receipt} />
    </>
  );
}

function confirmationBlocked(
  decision: ReturnType<typeof useDecision>,
  acceptanceBlocked: string | undefined,
  permissions: { allowReject: boolean; allowRollback: boolean; allowReset: boolean },
) {
  const pending = decision.pending!;
  if (decision.requiresFreshPreview) return true;
  if (!confirmationAuthorized(decision.history, pending.request)) return true;
  const { action } = pending.request;
  if (action === 'reject') return !permissions.allowReject;
  if (action === 'rollback') return !permissions.allowRollback;
  if (action === 'reset') return !permissions.allowReset;
  return Boolean(
    pending.staleReason ||
    acceptanceBlocked ||
    pending.preview.rejectionOnly ||
    pending.preview.staleReason,
  );
}

function ReceiptStatus({ receipt }: { receipt: ReturnType<typeof useDecision>['receipt'] }) {
  const { t } = useTranslation();
  return (
    receipt && (
      <p role="status">
        {t('improvements.receipt')}: {receipt.id} — {t(`improvements.${receipt.action}`)}
      </p>
    )
  );
}
