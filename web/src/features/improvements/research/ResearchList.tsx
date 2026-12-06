import { useTranslation } from 'react-i18next';
import type { ImprovementListView } from '../../../../../src/presentation/ipc/contract/index.ts';
import { Empty } from '../../../shared/ui/feedback/empty.tsx';
import { Button } from '../../../shared/ui/forms/button.tsx';

export function ResearchList({
  page,
  href,
  onPage,
}: {
  page: ImprovementListView;
  href: (id: string) => string;
  onPage: (offset: number) => void;
}) {
  const { t } = useTranslation();
  const keys = {
    problems: 'problems',
    hypotheses: 'hypotheses',
    experiments: 'experiments',
    awaitingDecision: 'awaiting',
    accepted: 'accepted',
    rejected: 'rejected',
  } as const;
  return (
    <>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-6">
        {(Object.keys(keys) as (keyof typeof keys)[]).map((key) => (
          <div key={key} className="rounded border p-3">
            <dt>{t(`improvements.${keys[key]}`)}</dt>
            <dd>{page.summary[key]}</dd>
          </div>
        ))}
      </dl>
      {page.detection?.map((item) => (
        <p key={`${item.pipeline}:${item.patternKey}`} role="status">
          {item.pipeline} · {item.reason} · {item.used} / {item.required}
          {' · '}
          {t('improvements.waiting')}: {item.status}
          {item.analysisReason ? ` · ${item.analysisReason}` : ''}
          {item.cooldownUntil > 0 ? ` · ${new Date(item.cooldownUntil).toISOString()}` : ''}
        </p>
      ))}
      {page.items.length === 0 ? (
        <Empty title={t('improvements.empty')} />
      ) : (
        <ul className="divide-y">
          {page.items.map((item) => (
            <li key={item.id} className="py-3">
              <a className="font-medium underline" href={href(item.id)}>
                {item.id}
              </a>{' '}
              · {item.pipeline} · {t(`improvements.stages.${item.stage}`)}
              <p>
                {t('improvements.updated')}: {new Date(item.updatedAt).toISOString()}
              </p>
              {item.reason && <p>{item.reason.code}</p>}
            </li>
          ))}
        </ul>
      )}
      <ResearchPagination page={page} onPage={onPage} />
    </>
  );
}

function ResearchPagination({
  page,
  onPage,
}: {
  page: ImprovementListView;
  onPage: (offset: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t('improvements.page', {
        from: Math.min(page.total, page.offset + 1),
        to: Math.min(page.total, page.offset + page.items.length),
        total: page.total,
      })}
      className="flex items-center gap-3"
    >
      <Button
        variant="outline"
        disabled={page.offset === 0}
        onClick={() => onPage(Math.max(0, page.offset - page.limit))}
      >
        {t('improvements.previous')}
      </Button>
      <span>
        {t('improvements.page', {
          from: Math.min(page.total, page.offset + 1),
          to: Math.min(page.total, page.offset + page.items.length),
          total: page.total,
        })}
      </span>
      <Button
        variant="outline"
        disabled={page.offset + page.limit >= page.total}
        onClick={() => onPage(page.offset + page.limit)}
      >
        {t('improvements.next')}
      </Button>
    </nav>
  );
}
