import { useTranslation } from 'react-i18next';

import type { GroupCtx } from '../screen/useGroupCtx.ts';
import { attemptAt, receiptAt } from './evidence.ts';
import { ManagedReadNotice } from './ManagedPanel.tsx';
import { ReceiptArtifact } from './ReceiptArtifact.tsx';
import { ReceiptList } from './ReceiptList.tsx';
import type { ManagedRead } from './useManagedStep.ts';

export function ManagedArtifacts({ ctx, read }: { ctx: GroupCtx; read: ManagedRead }) {
  const { t } = useTranslation();
  const { receipt, openAttempt, openStep, evidenceHref, view } = ctx;
  if (receipt === undefined)
    return read.managed ? (
      <section aria-label={t('managedRun.receipts')} className="grid min-w-0 gap-2">
        <h3 className="font-semibold">{t('managedRun.receipts')}</h3>
        <ReceiptList checks={read.managed.checks} step={read.managed.step} href={evidenceHref} />
      </section>
    ) : null;
  const attempt =
    view && openAttempt !== undefined ? attemptAt(view.attempts, openStep, openAttempt) : undefined;
  const check = receiptAt(read.managed, attempt, receipt);
  if (read.error) return <ManagedReadNotice read={read} />;
  if (attempt && read.loading && !check) return <ManagedReadNotice read={read} />;
  if (!attempt || !check || !read.scope)
    return <p role="alert">{t('managedRun.invalidAddress')}</p>;
  const key = JSON.stringify([
    read.scope.runId,
    read.scope.group,
    read.scope.step,
    attempt.seq,
    check.id,
  ]);
  const back = evidenceHref?.(attempt.stepId, attempt.seq);
  return (
    <ReceiptArtifact
      key={key}
      api={ctx.api}
      target={{ ...read.scope, attempt: attempt.seq, receiptId: check.id }}
      name={check.checkId}
      {...(back ? { back } : {})}
      available={check.log === 'available'}
    />
  );
}
