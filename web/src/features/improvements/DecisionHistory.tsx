import { useTranslation } from 'react-i18next';
import type { DecisionReceipt } from '../../../../src/presentation/ipc/contract/index.ts';

export function DecisionHistory({
  history,
  busy,
  onControl,
  allowRollback,
  allowReset,
}: {
  history: DecisionReceipt[];
  busy: boolean;
  allowRollback: boolean;
  allowReset: boolean;
  onControl(action: 'rollback' | 'reset', receipt: DecisionReceipt): void;
}) {
  const { t } = useTranslation();
  return (
    <section>
      <h3>{t('improvements.history')}</h3>
      <ul>
        {history.map((receipt) => (
          <li key={receipt.id}>
            <strong>{t(`improvements.${receipt.action}`)}</strong> — {receipt.actor} —{' '}
            {new Date(receipt.at).toLocaleString()}
            <p>
              {receipt.id} / {receipt.previewDigest}
            </p>
            {receipt.reason && <p>{receipt.reason}</p>}
            <h4>{t('improvements.diff')}</h4>
            <pre>{receipt.publication?.diff ?? receipt.preview.diff}</pre>
            <h4>{t('improvements.evidence')}</h4>
            <p>{receipt.preview.comparisonRef}</p>
            <ul>
              {receipt.preview.evidence.map((ref) => (
                <li key={ref}>{ref}</li>
              ))}
            </ul>
            {allowRollback &&
              receipt.authorizedActions?.rollback &&
              receipt.action === 'accept' &&
              !history.some(
                (item) => item.action === 'rollback' && item.decisionId === receipt.id,
              ) && (
                <button disabled={busy} onClick={() => onControl('rollback', receipt)}>
                  {t('improvements.rollback')}
                </button>
              )}
            {allowReset &&
              receipt.authorizedActions?.reset &&
              receipt.action === 'reject' &&
              !history.some(
                (item) => item.action === 'reset' && item.decisionId === receipt.id,
              ) && (
                <button disabled={busy} onClick={() => onControl('reset', receipt)}>
                  {t('improvements.reset')}
                </button>
              )}
          </li>
        ))}
      </ul>
    </section>
  );
}
