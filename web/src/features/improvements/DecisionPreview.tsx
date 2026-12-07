import { useTranslation } from 'react-i18next';
import type { DecisionPreview as Preview } from '../../../../src/presentation/ipc/contract/index.ts';

export function DecisionPreview({
  preview,
  reverse = false,
}: {
  preview: Preview;
  reverse?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <section aria-label={t('improvements.scope')}>
      {preview.rejectionOnly && <p role="alert">{t('improvements.rejectionOnly')}</p>}
      {preview.staleReason && <p role="alert">{preview.staleReason}</p>}
      <h3>{t('improvements.scope')}</h3>
      <dl>
        <dt>{t('improvements.repository')}</dt>
        <dd>{preview.repository}</dd>
        <dt>{t('improvements.pipeline')}</dt>
        <dd>
          {preview.pipeline} / {preview.step}
        </dd>
        <dt>{t('improvements.source')}</dt>
        <dd>
          {preview.file} ({preview.sourceKind})
        </dd>
        <dt>{t('improvements.revision')}</dt>
        <dd>
          {preview.expectedRevision} / {preview.previewDigest}
        </dd>
      </dl>
      <p>{t('improvements.futureOnly')}</p>
      <h3>{t('improvements.diff')}</h3>
      <pre className="max-w-full overflow-auto rounded border p-3">
        {preview.diff === null
          ? t('improvements.unknown')
          : reverse
            ? preview.diff
                .split('\n')
                .map((line) =>
                  line.startsWith('+')
                    ? `-${line.slice(1)}`
                    : line.startsWith('-')
                      ? `+${line.slice(1)}`
                      : line,
                )
                .join('\n')
            : preview.diff}
      </pre>
      <details>
        <summary>{t('improvements.versionHashes')}</summary>
        <h4>{t('improvements.hashBefore')}</h4>
        <pre className="max-w-full overflow-auto">{reverse ? preview.after : preview.before}</pre>
        <h4>{t('improvements.hashAfter')}</h4>
        <pre className="max-w-full overflow-auto">{reverse ? preview.before : preview.after}</pre>
      </details>
      <h3>{t('improvements.evidence')}</h3>
      <p>{preview.comparisonRef}</p>
      <ul>
        {preview.evidence.map((ref) => (
          <li key={ref}>{ref}</li>
        ))}
      </ul>
    </section>
  );
}
