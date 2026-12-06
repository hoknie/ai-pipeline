import { useTranslation } from 'react-i18next';
import type { ImprovementDetailView } from '../../../../../src/presentation/ipc/contract/index.ts';
import { formatRoute } from '../../../shared/lib/nav/route.ts';

export function ResearchEvidence({ detail }: { detail: ImprovementDetailView }) {
  const { t } = useTranslation();
  return (
    <>
      <section>
        <h3>{t('improvements.evidence')}</h3>
        <ul>
          {detail.research.evidence.map((id) => (
            <li key={id}>
              <a
                className="underline"
                href={formatRoute({ view: 'runs', run: id, group: null, step: null, tab: null })}
              >
                {t('improvements.sourceTask', { id })}
              </a>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h3>{t('improvements.diff')}</h3>
        <pre className="overflow-auto whitespace-pre-wrap rounded border p-3">
          {detail.research.diff ??
            t(`improvements.${detail.research.candidate ? 'unknown' : 'notYet'}`)}
        </pre>
        <p>{t('improvements.futureOnly')}</p>
      </section>
    </>
  );
}

export function ResearchTimeline({ detail }: { detail: ImprovementDetailView }) {
  const { t } = useTranslation();
  return (
    <section>
      <h3>{t('improvements.timeline')}</h3>
      <ol>
        {detail.history.map((entry) => (
          <li key={entry.eventId}>
            <time dateTime={new Date(entry.at).toISOString()}>
              {new Date(entry.at).toISOString()}
            </time>{' '}
            · {entry.event.type} · {entry.revision}
          </li>
        ))}
      </ol>
    </section>
  );
}
