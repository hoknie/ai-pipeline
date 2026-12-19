import { useTranslation } from 'react-i18next';

import type { GroupView } from '../../../../shared/api/types.ts';
import { duration, reasonLabel } from '../../../../shared/lib/format.ts';
import { Alert } from '../../../../shared/ui/feedback/alert.tsx';
import { Button } from '../../../../shared/ui/forms/button.tsx';

/** A read-only explanation except for the same explicitly authorized Continue command. */
export function ImplementationContinuation({
  view,
  busy,
  allowed,
  onContinue,
}: {
  view: GroupView;
  busy: boolean;
  allowed: boolean;
  onContinue?: ((attemptSeq: number) => void) | undefined;
}) {
  const { t } = useTranslation();
  const recovery = view.implementationContinuation;
  if (!recovery) return null;
  const unit = view.singleUnit;
  const canContinue =
    recovery.state === 'ready' &&
    recovery.canContinue &&
    recovery.attemptSeq !== undefined &&
    !!onContinue;
  return (
    <section aria-label={t('runs.implementationContinuation.label')}>
      <Alert
        variant={recovery.state === 'stopped' ? 'destructive' : 'warn'}
        className="flex min-w-0 flex-col items-start gap-3 sm:flex-row sm:items-center"
      >
        <div className="min-w-0 flex-1 break-words">
          <p className="font-medium">
            {recovery.attemptSeq === undefined
              ? t('runs.implementationContinuation.stopped')
              : t(`runs.implementationContinuation.${recovery.state}`, {
                  seq: recovery.attemptSeq,
                })}
          </p>
          <p>
            {t(`runs.implementationContinuation.reasons.${recovery.reason}`, {
              defaultValue: reasonLabel(recovery.reason, t),
            })}
          </p>
          {recovery.state === 'waiting_exit' ? (
            <p>
              {t(
                `runs.implementationContinuation.${recovery.reason === 'waiting_for_runtime_exit' ? 'runtimeBarrier' : 'barrier'}`,
              )}
            </p>
          ) : null}
          {recovery.state === 'ready' && recovery.automatic ? (
            <p>{t('runs.implementationContinuation.automatic')}</p>
          ) : null}
          {unit ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {t('runs.implementationContinuation.budget', {
                spent: duration(unit.spentMs),
                limit: duration(unit.limitMs),
                remaining: duration(unit.remainingMs),
              })}
            </p>
          ) : null}
        </div>
        {canContinue ? (
          <Button
            size="sm"
            loading={busy}
            disabled={!allowed}
            onClick={() => onContinue?.(recovery.attemptSeq!)}
          >
            {t('runs.header.continue')}
          </Button>
        ) : null}
      </Alert>
    </section>
  );
}
