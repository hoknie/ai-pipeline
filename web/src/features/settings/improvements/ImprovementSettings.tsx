import { useTranslation } from 'react-i18next';

import type { ImprovementsApi } from '../../../shared/api/catalog/improvementsApi.ts';
import { Alert } from '../../../shared/ui/feedback/alert.tsx';
import { improvementLabels } from './labels.ts';
import { useImprovementSettings } from './useImprovementSettings.ts';
import { PolicyForm } from './PolicyForm.tsx';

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
  const model = useImprovementSettings(api, scope, repository, text.invalid, onDirty);
  const { view, error, target } = model;

  return (
    <section
      className="flex max-w-4xl flex-col gap-4"
      aria-label={t('settingsPage.group.improvements')}
    >
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {!view ? (
        !error && target ? (
          <p role="status">{text.loading}</p>
        ) : null
      ) : (
        <>
          <PolicyForm model={model} text={text} />
          <dl className="text-sm">
            <dt>{text.revision}</dt>
            <dd className="break-all">{view.effective.revision}</dd>
            {view.reason ? (
              <>
                <dt>{text.reason}</dt>
                <dd role="status">{JSON.stringify(view.reason)}</dd>
              </>
            ) : null}
          </dl>
          {(
            [
              [text.global, view.global],
              [text.project, view.project],
              [text.effective, view.effective],
              [text.origins, view.origins],
            ] as const
          ).map(([label, value]) => (
            <details key={label} open={label === text.effective}>
              <summary>{label}</summary>
              <pre className="overflow-auto whitespace-pre-wrap text-xs">
                {JSON.stringify(value, null, 2)}
              </pre>
            </details>
          ))}
        </>
      )}
    </section>
  );
}
