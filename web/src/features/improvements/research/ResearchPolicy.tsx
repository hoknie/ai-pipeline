import { useTranslation } from 'react-i18next';
import type { ImprovementsApi } from '../../../shared/api/catalog/improvementsApi.ts';
import { useResearchRead } from './useResearchRead.ts';
import { Alert } from '../../../shared/ui/feedback/alert.tsx';
import { Button } from '../../../shared/ui/forms/button.tsx';
import { ResearchQuotas } from './ResearchQuotas.tsx';

export function ResearchPolicy({
  api,
  repository,
  pipeline,
  showQuotas = true,
}: {
  api: ImprovementsApi;
  repository: string;
  pipeline?: string | null;
  showQuotas?: boolean;
}) {
  const { t } = useTranslation();
  const read = useResearchRead(`policy:${repository}:${pipeline ?? ''}`, () =>
    api.improvementSettingsGet({ level: 'project', repository, ...(pipeline ? { pipeline } : {}) }),
  );
  return (
    <div role="status">
      {read.error && (
        <Alert>
          {read.error}
          <Button onClick={() => void read.refresh()}>{t('improvements.retry')}</Button>
        </Alert>
      )}
      {read.data?.effective.mode === 'off' && <p>{t('improvements.off')}</p>}
      {read.data?.reason && (
        <p>
          {t('improvements.waiting')}: {read.data.reason.code}
          {read.data.reason.message && ` · ${read.data.reason.message}`}
        </p>
      )}
      {read.data && showQuotas && <ResearchQuotas quotas={read.data.quotas} />}
    </div>
  );
}
