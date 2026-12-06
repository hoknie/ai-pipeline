import { useTranslation } from 'react-i18next';
import type { ImprovementResourcesView } from '../../../../../src/presentation/ipc/contract/index.ts';
import { ResearchQuotas } from './ResearchQuotas.tsx';

export function ResearchResources({ resources }: { resources: ImprovementResourcesView }) {
  const { t } = useTranslation();
  const value = (amount: number | null | undefined) => amount ?? t('improvements.unknown');
  return (
    <section aria-label={t('improvements.resources')}>
      <h3>{t('improvements.resources')}</h3>
      {resources.quotas && <ResearchQuotas quotas={resources.quotas} />}
      <div className="grid gap-3 md:grid-cols-2">
        {(['analysis', 'generation'] as const).map((stage) => {
          const usage = resources.usage[stage];
          return (
            <section key={stage} className="rounded border p-3">
              <h4>{t(`improvements.${stage}`)}</h4>
              <dl className="grid grid-cols-2 gap-2">
                <dt>
                  {t('improvements.reserved')} · {t('improvements.money')}
                </dt>
                <dd>{value(usage.reserved)}</dd>
                <dt>
                  {t('improvements.measured')} · {t('improvements.money')}
                </dt>
                <dd>{value(usage.measured)}</dd>
                <dt>
                  {t('improvements.reserved')} · {t('improvements.tokens')}
                </dt>
                <dd>{value(usage.reservedTokens)}</dd>
                <dt>
                  {t('improvements.measured')} · {t('improvements.tokens')}
                </dt>
                <dd>{value(usage.measuredTokens)}</dd>
              </dl>
            </section>
          );
        })}
      </div>
      <h4>{t('improvements.probes')}</h4>
      {resources.probes?.map((probe) => (
        <dl key={probe.id} className="grid grid-cols-2 gap-2 border-b py-2">
          <dt>{probe.experimentId}</dt>
          <dd>{probe.status}</dd>
          <dt>{t('improvements.measured')}</dt>
          <dd>{value(probe.spent?.runs)}</dd>
          <dt>{t('improvements.tokens')}</dt>
          <dd>
            {probe.spent?.unknownTokens ? t('improvements.unknown') : value(probe.spent?.tokens)}
          </dd>
          <dt>{t('improvements.money')}</dt>
          <dd>{t('improvements.unknown')}</dd>
          {probe.reason && (
            <>
              <dt>{t('improvements.waiting')}</dt>
              <dd>{probe.reason}</dd>
            </>
          )}
          {probe.admissionReason && (
            <>
              <dt>{t('improvements.scope')}</dt>
              <dd>
                {probe.admissionReason.scope ?? t('improvements.unknown')} ·{' '}
                {probe.admissionReason.code} · {value(probe.admissionReason.used)} /{' '}
                {value(probe.admissionReason.limit)}
                {probe.admissionReason.nextAt !== undefined &&
                  ` · ${new Date(probe.admissionReason.nextAt).toISOString()}`}
              </dd>
            </>
          )}
        </dl>
      ))}
    </section>
  );
}
