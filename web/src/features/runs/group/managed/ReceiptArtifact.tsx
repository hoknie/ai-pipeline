import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import type { Api } from '../../../../shared/api/api.ts';
import type { CheckOutput } from '../../../../shared/api/runs/managedApi.ts';
import { Button } from '../../../../shared/ui/forms/button.tsx';
import { useCheckStream } from './useCheckStream.ts';

type ReceiptTarget = Omit<CheckOutput, 'offset' | 'limit' | 'stream'>;

function OutputStream({
  api,
  target,
  stream,
}: {
  api: Api;
  target: ReceiptTarget;
  stream: CheckOutput['stream'];
}) {
  const { t } = useTranslation();
  const { page, text, pending, error, more } = useCheckStream(api, { ...target, stream });
  const label = t(`managedRun.${stream}`);
  return (
    <section aria-label={label} className="grid min-w-0 gap-2 rounded border p-2">
      <h4 className="font-medium">{label}</h4>
      {page && (!page.complete || page.losses.length > 0) ? (
        <p role="status" className="text-sm break-words">
          {t('managedRun.truncated')}{' '}
          {page.losses
            .map((code) =>
              t(`managedRun.loss.${code}`, { defaultValue: t('managedRun.loss.stream-loss') }),
            )
            .join(' · ')}
        </p>
      ) : null}
      {text ? (
        <pre
          aria-label={label}
          tabIndex={0}
          className="max-h-80 min-w-0 overflow-auto rounded bg-muted p-2 text-xs"
        >
          {text}
        </pre>
      ) : null}
      {!text && page?.eof && page.complete && page.losses.length === 0 ? (
        <p>{t('managedRun.emptyOutput')}</p>
      ) : null}
      {pending ? <p role="status">{t('managedRun.loadingOutput')}</p> : null}
      {error ? <p role="alert">{t(`managedRun.${error}`)}</p> : null}
      {!page?.eof && (!error || error === 'readError') ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={more}
          className="justify-self-start"
        >
          {t(error ? 'managedRun.readAgain' : 'managedRun.moreOutput', { stream: label })}
        </Button>
      ) : null}
      {page?.eof ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t('managedRun.endOutput')}
        </p>
      ) : null}
    </section>
  );
}

export function ReceiptArtifact({
  api,
  target,
  name,
  back,
  available,
}: {
  api: Api;
  target: ReceiptTarget;
  name: string;
  back?: string;
  available: boolean;
}) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section aria-label={t('managedRun.output')} className="grid min-w-0 gap-2 break-words">
      <h3 ref={heading} tabIndex={-1} className="font-semibold">
        {t('managedRun.artifactTitle', { check: name, seq: target.attempt })}
      </h3>
      {back ? (
        <a className="justify-self-start text-primary underline" href={back}>
          {t('managedRun.backToAttempt', { seq: target.attempt })}
        </a>
      ) : null}
      {available ? (
        <>
          <OutputStream api={api} target={target} stream="stdout" />
          <OutputStream api={api} target={target} stream="stderr" />
        </>
      ) : (
        <p role="status">{t('managedRun.unavailable')}</p>
      )}
    </section>
  );
}
