import type { Api } from '../../../shared/api/api.ts';
import type { AttemptView } from '../../../shared/api/types.ts';
import { useTranslation } from 'react-i18next';
import type { ManagedStepView } from '../../../../../src/feature/runs/types/index.ts';

import { Attempt } from './Attempt.tsx';
import type { EvidenceHref } from './managed/evidence.ts';
import { ReceiptList } from './managed/ReceiptList.tsx';

/** Attempts of a group as a vertical timeline. */
export function AttemptTimeline({
  api,
  runId,
  group,
  attempts,
  openSeq,
  lastSeq,
  rawLog,
  onlyReplies,
  showJson,
  retryable,
  onRetry,
  onMessage,
  addressed = false,
  managed,
  evidenceHref,
}: {
  api: Api;
  runId: string;
  group: string;
  attempts: AttemptView[];
  openSeq: number | null;
  lastSeq: number | null;
  rawLog: string[] | null;
  onlyReplies: boolean;
  showJson: boolean;
  /** The last attempt of a failed group can be retried. */
  retryable: boolean;
  onRetry: () => void;
  /** Opens the message to the specialist; offered for the running last attempt. */
  onMessage?: () => void;
  addressed?: boolean;
  managed?: ManagedStepView | null;
  evidenceHref?: EvidenceHref | undefined;
}) {
  const { t } = useTranslation();
  if (attempts.length === 0)
    return <p className="text-sm text-muted-foreground">{t('runs.attempt.none')}</p>;
  return (
    <ol aria-label={t('runs.attempt.list')} className="ml-1.5 flex flex-col gap-2 border-l pb-1">
      {attempts.map((attempt) => (
        <Attempt
          key={attempt.seq}
          api={api}
          runId={runId}
          group={group}
          attempt={attempt}
          initiallyOpen={attempt.seq === openSeq}
          addressed={addressed && attempt.seq === openSeq}
          rawLog={attempt.seq === lastSeq ? rawLog : null}
          onlyReplies={onlyReplies}
          showJson={showJson}
          {...(attempt.seq === lastSeq && retryable ? { onRetry } : {})}
          {...(attempt.seq === lastSeq &&
          onMessage &&
          attempt.status === 'running' &&
          attempt.verdict === null &&
          !attempt.interrupting
            ? { onMessage }
            : {})}
        >
          {managed?.step === attempt.stepId ? (
            <section
              aria-label={t('managedRun.receipts')}
              className="grid min-w-0 gap-2 border-t p-3"
            >
              <h4 className="text-sm font-medium">{t('managedRun.receipts')}</h4>
              <ReceiptList
                checks={managed.checks.filter((check) => check.attempt === attempt.seq)}
                step={attempt.stepId}
                href={evidenceHref}
              />
            </section>
          ) : null}
        </Attempt>
      ))}
    </ol>
  );
}
