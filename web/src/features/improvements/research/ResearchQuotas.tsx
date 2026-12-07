import { useTranslation } from 'react-i18next';
import type { ImprovementQuota } from '../../../../../src/feature/swarm-config/types/index.ts';

export function ResearchQuotas({ quotas }: { quotas?: ImprovementQuota[] }) {
  const { t } = useTranslation();
  const number = (amount: number | null | undefined) => amount ?? t('improvements.unknown');
  const units = { cost: 'money', tokens: 'tokens', slots: 'slots', runs: 'runs' } as const;
  return (
    <section aria-label={t('improvements.resources')}>
      {!quotas?.length ? (
        <p>{t('improvements.unknown')}</p>
      ) : (
        <div className="overflow-auto">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead className="border-b bg-muted/40 text-muted-foreground [&_th]:px-3 [&_th]:py-3 [&_th]:font-medium">
              <tr>
                {(
                  [
                    'scope',
                    'window',
                    'limit',
                    'reserved',
                    'measured',
                    'remaining',
                    'nextAt',
                  ] as const
                ).map((key) => (
                  <th key={key}>{t(`improvements.${key}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y [&_td]:px-3 [&_td]:py-3 [&_td]:tabular-nums [&_th]:px-3 [&_th]:py-3 [&_th]:font-medium">
              {quotas.map((quota) => (
                <tr key={`${quota.stage}:${quota.scope}:${quota.unit}:${quota.window}`}>
                  <th scope="row">
                    {t(`improvements.${quota.stage}`)} ·{' '}
                    {t(`improvements.${quota.scope === 'global' ? 'global' : 'projectScope'}`)} ·{' '}
                    {t(`improvements.${units[quota.unit]}`)}
                  </th>
                  <td>{t(`improvements.${quota.window === '24h' ? 'hours24' : 'active'}`)}</td>
                  <td>{number(quota.limit)}</td>
                  <td>{number(quota.reserved)}</td>
                  <td>{number(quota.measured)}</td>
                  <td>
                    {number(quota.remaining)}
                    {quota.reason && <p>{quota.reason}</p>}
                  </td>
                  <td>
                    {quota.nextAt === null ? (
                      t('improvements.unknown')
                    ) : (
                      <time dateTime={new Date(quota.nextAt).toISOString()}>
                        {new Date(quota.nextAt).toISOString()}
                      </time>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
