import { useTranslation } from 'react-i18next';
import type { ImprovementsApi } from '../../../shared/api/catalog/improvementsApi.ts';
import { useResearchRead } from './useResearchRead.ts';
import { Alert } from '../../../shared/ui/feedback/alert.tsx';
import { Button } from '../../../shared/ui/forms/button.tsx';
import { ResearchQuotas } from './ResearchQuotas.tsx';
import {
  improvementCopy,
  improvementReason,
} from '../../../shared/i18n/locales/improvementExperience.ts';
import { improvementLabels } from '../../../shared/i18n/locales/improvementPolicyModes.ts';
import { Settings2 } from 'lucide-react';

export function ResearchPolicy({
  api,
  repository,
  pipeline,
  showQuotas = true,
  onOpenSettings,
}: {
  api: ImprovementsApi;
  repository: string;
  pipeline?: string | null;
  showQuotas?: boolean;
  onOpenSettings?: (repository: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const copy = improvementCopy(i18n.language);
  const modes =
    improvementLabels[i18n.language.split('-')[0] as keyof typeof improvementLabels] ??
    improvementLabels.en;
  const read = useResearchRead(`policy:${repository}:${pipeline ?? ''}`, () =>
    api.improvementSettingsGet({ level: 'project', repository, ...(pipeline ? { pipeline } : {}) }),
  );
  return (
    <section className="rounded-xl border bg-card" aria-label={copy.policy}>
      {read.error && (
        <Alert>
          {read.error}
          <Button onClick={() => void read.refresh()}>{t('improvements.retry')}</Button>
        </Alert>
      )}
      {read.loading && (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          {modes.loading}
        </p>
      )}
      {read.data && (
        <div className="flex flex-col items-start justify-between gap-4 p-4 sm:flex-row">
          <div role="status" className="min-w-0 flex-1 space-y-1">
            <p className="text-xs text-muted-foreground">{copy.policy}</p>
            <p className="font-medium">
              {read.data.effective.mode === 'off'
                ? t('improvements.off')
                : modes[read.data.effective.mode]}
            </p>
            {read.data.reason && (
              <p className="text-sm leading-relaxed text-muted-foreground">
                {improvementReason(i18n.language, read.data.reason.code)}
                {read.data.reason.message && ` · ${read.data.reason.message}`}
              </p>
            )}
          </div>
          {onOpenSettings && (
            <Button variant="outline" onClick={() => onOpenSettings(repository)}>
              <Settings2 className="size-4" />
              {modes.project}
            </Button>
          )}
        </div>
      )}
      {read.data && showQuotas && (
        <details className="border-t">
          <summary className="cursor-pointer px-4 py-3 text-xs font-medium text-muted-foreground hover:text-foreground">
            {t('improvements.resources')}
          </summary>
          <div className="px-4 pb-4">
            <ResearchQuotas quotas={read.data.quotas} />
          </div>
        </details>
      )}
    </section>
  );
}
