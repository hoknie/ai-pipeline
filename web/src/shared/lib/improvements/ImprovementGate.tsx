import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../ui/forms/button.tsx';
import { useImprovementAvailability } from './availability.tsx';

/** Guards children before mounting, including bookmarked settings and confirmation screens. */
export function ImprovementGate({
  children,
  exit = '#runs',
}: {
  children: ReactNode;
  exit?: string;
}) {
  const { t } = useTranslation();
  const availability = useImprovementAvailability();
  if (availability.status === 'enabled') return children;
  return (
    <section className="flex min-w-0 flex-col items-start gap-3 p-4">
      <p role={availability.status === 'error' ? 'alert' : 'status'}>
        {t(`improvements.availability.${availability.status}`)}
      </p>
      {availability.status === 'error' ? (
        <Button onClick={availability.retry}>{t('improvements.retry')}</Button>
      ) : null}
      <a className="text-primary underline" href={exit}>
        {t(
          exit.startsWith('#settings')
            ? 'improvements.availability.settings'
            : 'improvements.availability.exit',
        )}
      </a>
    </section>
  );
}
