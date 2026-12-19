import { useTranslation } from 'react-i18next';
import type { MouseEvent } from 'react';

import type { ManagedCheckView } from '../../../../../../src/feature/runs/types/index.ts';
import type { EvidenceHref } from './evidence.ts';

function rememberReceiptOrigin(event: MouseEvent<HTMLAnchorElement>, attemptHash: string) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    window.location.hash === attemptHash
  )
    return;
  // Leave native hash navigation to the link, with the exact attempt as the Back destination.
  window.history.replaceState(window.history.state, '', attemptHash);
}

export function ReceiptList({
  checks,
  step,
  href,
}: {
  checks: ManagedCheckView[];
  step: string;
  href?: EvidenceHref | undefined;
}) {
  const { t } = useTranslation();
  if (!checks.length)
    return <p className="text-sm text-muted-foreground">{t('managedRun.noReceipts')}</p>;
  return (
    <ul className="grid min-w-0 gap-2 text-sm">
      {checks.map((check) => (
        <li
          key={check.id}
          className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 break-words"
        >
          <span className="min-w-0 font-medium">{check.checkId}</span>
          <span>{t(`managedRun.scope.${check.scope}`)}</span>
          <span>{t('managedRun.seq', { seq: check.attempt })}</span>
          <span>
            {t('managedRun.outcomeLabel', { value: t(`managedRun.outcome.${check.outcome}`) })}
          </span>
          <span>
            {t('managedRun.freshnessLabel', {
              value: t(`managedRun.freshness.${check.freshness}`),
            })}
          </span>
          {href && check.log === 'available' ? (
            <a
              className="text-primary underline"
              href={href(step, check.attempt, check.id)}
              onClick={(event) => rememberReceiptOrigin(event, href(step, check.attempt))}
            >
              {t('managedRun.openOutput', { check: check.checkId, seq: check.attempt })}
            </a>
          ) : (
            <span className="text-muted-foreground">{t('managedRun.unavailable')}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
