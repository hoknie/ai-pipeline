import { useTranslation } from 'react-i18next';
import type { AttemptView } from '../../../shared/api/types.ts';

export function ReviewResult({ attempt }: { attempt: AttemptView }) {
  const { t } = useTranslation();
  if (!attempt.review && !attempt.implementation && !attempt.strategy) return null;
  return (
    <section
      aria-label={t('runs.reviewCycle.title')}
      className="space-y-3 rounded-lg border p-3 text-sm"
    >
      <h4 className="font-semibold">{t('runs.reviewCycle.title')}</h4>
      {attempt.review?.findings.map((finding) => (
        <article key={finding.id} className="space-y-1 rounded border p-2">
          <p className="font-medium">
            {finding.id} · {t(`runs.reviewCycle.${finding.severity}`)} · {finding.file}
          </p>
          <p>{finding.scenario}</p>
          <p>
            {t('runs.reviewCycle.expected')}: {finding.expected}
          </p>
          <p>
            {t('runs.reviewCycle.evidence')}: {finding.evidence}
          </p>
          <p>
            {t(`runs.reviewCycle.${finding.origin}`)}: {finding.reason}
          </p>
        </article>
      ))}
      {attempt.review?.resolved.map((closure) => (
        <p key={closure.id}>
          {t('runs.reviewCycle.resolved')} {closure.id}: {closure.evidence}
        </p>
      ))}
      {attempt.implementation ? (
        <>
          <p>
            {t('runs.reviewCycle.files')}: {attempt.implementation.files.join(', ')}
          </p>
          {attempt.implementation.resolutions.map((item) => (
            <p key={item.id}>
              {item.id}: {item.change}
              <br />
              {t('runs.reviewCycle.tests')}: {item.tests}
            </p>
          ))}
          {attempt.implementation.checks.map((check) => (
            <CheckResult
              key={check.receiptId ?? check.command}
              check={check}
              resolvedChecks={attempt.resolvedChecks}
            />
          ))}
        </>
      ) : null}
      {attempt.strategy ? (
        <>
          <p>{attempt.strategy.summary}</p>
          <ol className="list-decimal pl-5">
            {attempt.strategy.slices.map((slice, index) => (
              <li key={index}>
                {slice.title}: {slice.acceptance}
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </section>
  );
}

function CheckResult({
  check,
  resolvedChecks,
}: {
  check: NonNullable<AttemptView['implementation']>['checks'][number];
  resolvedChecks: AttemptView['resolvedChecks'];
}) {
  const { t } = useTranslation();
  if (check.receiptId === undefined) {
    return (
      <p>
        <code>{check.command}</code> · {t(`runs.reviewCycle.${check.result}`)}: {check.evidence}
      </p>
    );
  }
  const resolved = resolvedChecks?.find((item) => item.receiptId === check.receiptId);
  return (
    <div className="space-y-1">
      <p>
        {t('runs.reviewCycle.receipt')}: <code>{check.receiptId}</code>
      </p>
      {resolved ? (
        <>
          <p>
            <code>{resolved.command}</code> · {t('runs.reviewCycle.historicalOutcome')}:{' '}
            <code>{resolved.result}</code>
          </p>
          <p>{resolved.evidence}</p>
        </>
      ) : null}
      <p>{t('runs.reviewCycle.freshnessUnknown')}</p>
    </div>
  );
}
