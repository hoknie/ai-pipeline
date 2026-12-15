import { useTranslation } from 'react-i18next';

import type { ImprovementsApi } from '../../../shared/api/catalog/improvementsApi.ts';
import { Alert } from '../../../shared/ui/feedback/alert.tsx';
import { improvementLabels } from '../../../shared/i18n/locales/improvementPolicyModes.ts';
import { useImprovementSettings } from './useImprovementSettings.ts';
import { PolicyForm } from './PolicyForm.tsx';
import { Button } from '../../../shared/ui/forms/button.tsx';
import { formatRoute } from '../../../shared/lib/nav/route.ts';
import { improvementsRoute } from '../../../shared/lib/nav/improvementsRoute.ts';
import { policyLabels } from '../../../shared/i18n/locales/improvementPolicy.ts';
import { PolicyQuotas } from './PolicyQuotas.tsx';
import {
  improvementCopy,
  improvementReason,
} from '../../../shared/i18n/locales/improvementExperience.ts';

type Props = {
  api: ImprovementsApi;
  scope: 'global' | 'project';
  repository: string | null;
  onDirty?: (dirty: boolean) => void;
};

/** A policy editor only: every effective value and refusal is supplied by the daemon. */
export function ImprovementSettings({ api, scope, repository, onDirty }: Props) {
  const { t, i18n } = useTranslation();
  const language = i18n.language.split('-')[0] as keyof typeof improvementLabels;
  const text = improvementLabels[language] ?? improvementLabels.en;
  const labels = policyLabels(language);
  const copy = improvementCopy(language);
  const model = useImprovementSettings(api, scope, repository, text.invalid, onDirty);
  const { view, error, target } = model;

  return (
    <section
      className="flex max-w-4xl flex-col gap-4"
      aria-label={t('settingsPage.group.improvements')}
    >
      {error ? (
        <Alert variant="destructive" className="whitespace-pre-wrap">
          {model.refreshFailed ? `${text.savedRefreshFailed}: ` : ''}
          {error}
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-medium">{scope === 'global' ? text.global : text.project}</p>
        <a
          className="text-primary underline"
          href={formatRoute(improvementsRoute({ project: repository }))}
        >
          {copy.history}
        </a>
        <Button variant="ghost" size="sm" disabled={model.busy} onClick={model.reload}>
          {labels.reload}
        </Button>
      </div>
      {!view ? (
        !error && target ? (
          <p role="status">{text.loading}</p>
        ) : null
      ) : (
        <>
          <div className="space-y-2 rounded-xl border border-primary/20 bg-primary/5 p-5">
            <p className="text-xs font-medium tracking-wide text-muted-foreground">
              {text.effective}
            </p>
            <p className="text-lg font-semibold">{text[view.effective.mode]}</p>
            {view.reason && (
              <p role="status" className="text-sm leading-relaxed">
                {improvementReason(language, view.reason.code)}
                {view.reason.message ? ` · ${view.reason.message}` : ''}
              </p>
            )}
          </div>
          <p className="text-sm text-muted-foreground">{copy.limitsHint}</p>
          <PolicyForm model={model} text={text} />
          <details className="rounded-xl border bg-card p-5">
            <summary className="cursor-pointer font-medium">{copy.details}</summary>
            <div className="mt-4 space-y-4">
              <PolicyQuotas view={view} />
              <dl className="text-sm">
                <dt>{text.revision}</dt>
                <dd className="break-all">{view.effective.revision}</dd>
                {view.reason ? (
                  <>
                    <dt>{text.reason}</dt>
                    <dd role="status">
                      {view.reason.code}
                      {view.reason.scope ? ` · ${view.reason.scope}` : ''}
                      {view.reason.field ? ` · ${view.reason.field}` : ''}
                    </dd>
                  </>
                ) : null}
              </dl>
            </div>
          </details>
        </>
      )}
    </section>
  );
}
