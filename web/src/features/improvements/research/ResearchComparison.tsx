import { useTranslation } from 'react-i18next';
import type { ImprovementDetailView } from '../../../../../src/presentation/ipc/contract/index.ts';
import { formatRoute } from '../../../shared/lib/nav/route.ts';

export function ResearchComparison({ research }: { research: ImprovementDetailView['research'] }) {
  const { t } = useTranslation();
  const comparison = research.comparison;
  return (
    <section aria-label={t('improvements.comparison')}>
      <h3>{t('improvements.comparison')}</h3>
      <dl className="grid grid-cols-2 gap-2">
        {(['baseline', 'candidate'] as const).map((key) => (
          <div key={key}>
            <dt>{t(`improvements.${key}`)}</dt>
            <dd className="break-all">
              {research[key]
                ? `${research[key].id} / ${research[key].digest}`
                : t('improvements.notYet')}
            </dd>
          </div>
        ))}
      </dl>
      <p>{t('improvements.cleanWarning')}</p>
      {!comparison ? (
        <p>{t(`improvements.${research.candidate ? 'unknown' : 'notYet'}`)}</p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-2">
            {(['wins', 'losses', 'ties', 'unknown'] as const).map((key) => (
              <div key={key}>
                <dt>{t(`improvements.${key}`)}</dt>
                <dd>{comparison[key]}</dd>
              </div>
            ))}
            <dt>{t('improvements.threshold')}</dt>
            <dd>
              {comparison.minimumPairs} / α {comparison.significanceLevel}
            </dd>
            <dt>{t('improvements.result')}</dt>
            <dd>
              p = {comparison.pValue};{' '}
              {t(`improvements.${comparison.significant ? 'significant' : 'insignificant'}`)};{' '}
              {comparison.reason}
              <p>{t(`improvements.${comparison.sameInput ? 'sameInput' : 'changedInput'}`)}</p>
            </dd>
          </dl>
          <div className="max-w-full overflow-x-auto">
            <table className="w-full text-left">
              <caption>{t('improvements.comparison')}</caption>
              <thead>
                <tr>
                  <th>{t('improvements.baseline')}</th>
                  <th>{t('improvements.candidate')}</th>
                  <th>{t('improvements.result')}</th>
                </tr>
              </thead>
              <tbody>
                {comparison.pairs.map((pair) => (
                  <tr key={pair.repetition}>
                    <td>
                      <RunLink id={pair.baselineRunId} />
                    </td>
                    <td>
                      <RunLink id={pair.candidateRunId} />
                    </td>
                    <td>
                      {t(
                        `improvements.${({ win: 'wins', loss: 'losses', tie: 'ties', unknown: 'unknown' } as const)[pair.outcome]}`,
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function RunLink({ id }: { id: string | null }) {
  const { t } = useTranslation();
  return id ? (
    <a
      className="underline"
      href={formatRoute({ view: 'runs', run: id, group: null, step: null, tab: null })}
    >
      {id}
    </a>
  ) : (
    t('improvements.unknown')
  );
}
