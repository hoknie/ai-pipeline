import { useTranslation } from 'react-i18next';
import type { ImprovementSettingsView } from '../../../../../src/feature/swarm-config/types/index.ts';
import { policyLabels, quotaLabels } from '../../../shared/i18n/locales/improvementPolicy.ts';

const units = { cost: 'money', tokens: 'tokens', slots: 'slots', runs: 'runs' } as const;

/** Balances are authoritative daemon projections, never reconstructed from this project's rows. */
export function PolicyQuotas({ view }: { view: ImprovementSettingsView }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language.split('-')[0]!;
  const text = quotaLabels[language as keyof typeof quotaLabels] ?? quotaLabels.en;
  const labels = policyLabels(language);
  const amount = (value: number | null) => (value === null ? text.unknown : String(value));
  return (
    <section aria-label={text.title} className="grid gap-3 sm:grid-cols-2">
      <h3 className="text-sm font-semibold sm:col-span-2">{text.title}</h3>
      {!view.quotas?.length ? (
        <p>{text.none}</p>
      ) : (
        view.quotas.map((quota, index) => (
          <article
            key={`${quota.stage}-${quota.scope}-${quota.unit}-${quota.window}-${index}`}
            className="space-y-3 rounded-lg border bg-muted/20 p-4 text-xs"
          >
            <h4 className="text-sm font-medium">
              {labels[quota.stage]} · {t(`improvements.${units[quota.unit]}`)}
            </h4>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 [&_dt]:text-muted-foreground [&_dd]:text-right [&_dd]:tabular-nums">
              <dt>{text.scope}</dt>
              <dd>
                {t(`improvements.${quota.scope === 'global' ? 'global' : 'projectScope'}`)} ·{' '}
                {t(`improvements.${quota.window === '24h' ? 'hours24' : 'active'}`)}
              </dd>
              <dt>{text.limit}</dt>
              <dd>{amount(quota.limit)}</dd>
              <dt>{text.reserved}</dt>
              <dd>{amount(quota.reserved)}</dd>
              <dt>{text.measured}</dt>
              <dd>{amount(quota.measured)}</dd>
              <dt>{text.remaining}</dt>
              <dd>{amount(quota.remaining)}</dd>
              <dt>{text.next}</dt>
              <dd>
                {quota.nextAt === null ? (
                  text.unknown
                ) : (
                  <time dateTime={new Date(quota.nextAt).toISOString()}>
                    {new Date(quota.nextAt).toLocaleString(i18n.language)}
                  </time>
                )}
              </dd>
            </dl>
            {quota.remaining === 0 ? (
              <p role="status">
                {text.exhausted}: {quota.scope}
              </p>
            ) : null}
            {quota.reason ? (
              <p>
                {text.reason}: {quota.reason}
              </p>
            ) : null}
          </article>
        ))
      )}
    </section>
  );
}
