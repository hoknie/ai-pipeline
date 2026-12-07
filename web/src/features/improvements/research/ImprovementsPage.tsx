import { useTranslation } from 'react-i18next';
import type { ImprovementsApi } from '../../../shared/api/catalog/improvementsApi.ts';
import type { ImprovementListParams } from '../../../../../src/presentation/ipc/contract/index.ts';
import type { Route } from '../../../shared/lib/nav/route.ts';
import { formatRoute } from '../../../shared/lib/nav/route.ts';
import {
  improvementFiltersOf,
  improvementsRoute,
} from '../../../shared/lib/nav/improvementsRoute.ts';
import { Alert } from '../../../shared/ui/feedback/alert.tsx';
import { Empty } from '../../../shared/ui/feedback/empty.tsx';
import { Button } from '../../../shared/ui/forms/button.tsx';
import { ResearchFilters } from './ResearchFilters.tsx';
import { ResearchList } from './ResearchList.tsx';
import { ResearchDetail } from './ResearchDetail.tsx';
import { useResearchRead } from './useResearchRead.ts';
import { ResearchPolicy } from './ResearchPolicy.tsx';
import { improvementCopy } from '../../../shared/i18n/locales/improvementExperience.ts';

export function ImprovementsPage({
  api,
  repository,
  repositories = [],
  route,
  onRoute,
  onOpenSettings,
}: {
  api: ImprovementsApi;
  repository: string | null;
  repositories?: string[];
  route: Route;
  onRoute: (route: Route) => void;
  onOpenSettings?: (repository: string) => void;
}) {
  const { t } = useTranslation();
  const filters = improvementFiltersOf(route);
  filters.project ??= repository;
  return (
    <main className="mx-auto w-full max-w-7xl space-y-6 p-4 sm:p-6">
      <ResearchHeader />
      {!route.run && (
        <ResearchFilters
          filters={filters}
          repositories={repositories}
          onChange={(patch) =>
            onRoute(
              improvementsRoute({
                ...filters,
                ...(patch.project !== undefined && patch.project !== filters.project
                  ? { sourceRun: null, sourceTask: null }
                  : {}),
                ...patch,
                offset: 0,
              }),
            )
          }
        />
      )}
      {filters.project && !route.run && (
        <ResearchPolicy
          api={api}
          repository={filters.project}
          pipeline={filters.pipeline}
          showQuotas={!route.run}
          onOpenSettings={onOpenSettings}
        />
      )}
      {route.run ? (
        <>
          <a className="underline" href={formatRoute(improvementsRoute(filters))}>
            {t('improvements.back')}
          </a>
          {filters.project ? (
            <Detail
              key={`${filters.project}:${route.run}`}
              api={api}
              repository={filters.project}
              id={route.run}
              onOpenSettings={onOpenSettings}
            />
          ) : (
            <Empty title={t('improvements.chooseProject')} />
          )}
        </>
      ) : (
        <>
          {filters.project ? (
            <List api={api} route={route} repository={filters.project} onRoute={onRoute} />
          ) : (
            <Empty title={t('improvements.chooseProject')} />
          )}
        </>
      )}
    </main>
  );
}

function List({
  api,
  route,
  repository,
  onRoute,
}: {
  api: ImprovementsApi;
  route: Route;
  repository: string;
  onRoute: (route: Route) => void;
}) {
  const { t } = useTranslation();
  const filters = improvementFiltersOf(route);
  filters.project = repository;
  const query: ImprovementListParams = {
    repository,
    ...(filters.pipeline ? { pipeline: filters.pipeline } : {}),
    ...(filters.status ? { stage: filters.status as ImprovementListParams['stage'] } : {}),
    ...(filters.sourceRun ? { sourceRunId: filters.sourceRun } : {}),
    ...(filters.sourceTask ? { sourceTaskId: filters.sourceTask } : {}),
    offset: filters.offset,
    limit: Math.min(100, filters.limit),
  };
  const read = useResearchRead(JSON.stringify([query, filters.period]), () =>
    api.improvementList({
      ...query,
      ...(filters.period !== 'all'
        ? { updatedFrom: Date.now() - Number.parseInt(filters.period) * 86400000 }
        : {}),
    }),
  );
  return (
    <>
      {read.loading && <p role="status">{t('improvements.loading')}</p>}
      {read.error && (
        <Alert variant="destructive">
          {read.error}
          <Button onClick={() => void read.refresh()}>{t('improvements.retry')}</Button>
        </Alert>
      )}
      {read.data && (
        <ResearchList
          page={read.data}
          href={(id) => formatRoute(improvementsRoute(filters, id))}
          onPage={(offset) => onRoute(improvementsRoute({ ...filters, offset }))}
        />
      )}
    </>
  );
}

function Detail({
  api,
  repository,
  id,
  onOpenSettings,
}: {
  api: ImprovementsApi;
  repository: string;
  id: string;
  onOpenSettings?: (repository: string) => void;
}) {
  const { t } = useTranslation();
  const read = useResearchRead(`${repository}:${id}`, () => api.improvementShow(repository, id));
  return (
    <>
      {read.loading && <p role="status">{t('improvements.loading')}</p>}
      {read.error && (
        <Alert variant="destructive">
          {read.error}
          <Button onClick={() => void read.refresh()}>{t('improvements.retry')}</Button>
        </Alert>
      )}
      {read.data && (
        <>
          <ResearchPolicy
            api={api}
            repository={repository}
            pipeline={read.data.state.pipeline}
            showQuotas={false}
            onOpenSettings={onOpenSettings}
          />
          <ResearchDetail
            api={api}
            detail={read.data}
            refresh={read.refresh}
            readError={read.error}
          />
        </>
      )}
    </>
  );
}

function ResearchHeader() {
  const { t, i18n } = useTranslation();
  const copy = improvementCopy(i18n.language);
  return (
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div className="max-w-2xl space-y-2">
        <h2 className="text-2xl font-semibold tracking-tight">{t('improvements.dashboard')}</h2>
        <p className="text-sm leading-relaxed text-muted-foreground">{copy.intro}</p>
      </div>
      <a
        className="inline-flex items-center rounded-md border bg-card px-3 py-2 text-sm font-medium hover:bg-accent"
        href="#settings/global/improvements"
      >
        {copy.settings}
      </a>
    </header>
  );
}
