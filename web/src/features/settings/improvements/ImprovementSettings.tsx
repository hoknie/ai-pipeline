import { useTranslation } from 'react-i18next';

import type { ImprovementsApi } from '../../../shared/api/catalog/improvementsApi.ts';
import { Alert } from '../../../shared/ui/feedback/alert.tsx';
import { improvementLabels } from '../../../shared/i18n/locales/improvementPolicyModes.ts';
import { useImprovementSettings } from './useImprovementSettings.ts';
import { PolicyForm } from './PolicyForm.tsx';
import { Button } from '../../../shared/ui/forms/button.tsx';
import { policyLabels } from '../../../shared/i18n/locales/improvementPolicy.ts';
import { PolicyQuotas } from './PolicyQuotas.tsx';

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
      <Button variant="outline" disabled={model.busy} onClick={model.reload}>
        {labels.reload}
      </Button>
      {!view ? (
        !error && target ? (
          <p role="status">{text.loading}</p>
        ) : null
      ) : (
        <>
          <PolicyForm model={model} text={text} />
          <PolicyQuotas view={view} />
          <dl className="text-sm">
            <dt>{text.revision}</dt>
            <dd className="break-all">{view.effective.revision}</dd>
            {view.reason ? (
              <>
                <dt>{text.reason}</dt>
                <dd role="status">
                  {view.reason.message ?? view.reason.code}
                  {view.reason.scope ? ` · ${view.reason.scope}` : ''}
                  {view.reason.field ? ` · ${view.reason.field}` : ''}
                </dd>
              </>
            ) : null}
          </dl>
          <p>{scope === 'global' ? text.global : text.project}</p>
        </>
      )}
    </section>
  );
}
