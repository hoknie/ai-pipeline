import { useTranslation } from 'react-i18next';
import type { ImprovementListView } from '../../../../../src/presentation/ipc/contract/index.ts';
import { Empty } from '../../../shared/ui/feedback/empty.tsx';
import { Button } from '../../../shared/ui/forms/button.tsx';
import { FlaskConical, ArrowUpRight } from 'lucide-react';
import {
  improvementCopy,
  improvementReason,
} from '../../../shared/i18n/locales/improvementExperience.ts';

export function ResearchList({
  page,
  href,
  onPage,
}: {
  page: ImprovementListView;
  href: (id: string) => string;
  onPage: (offset: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const copy = improvementCopy(i18n.language);
  return (
    <>
      <ResearchSummary summary={page.summary} />
      {page.detection?.map((item) => (
        <p key={`${item.pipeline}:${item.patternKey}`} role="status">
          {item.pipeline} · {item.reason} · {item.used} / {item.required}
          {' · '}
          {t('improvements.waiting')}: {item.status}
          {item.analysisReason ? ` · ${item.analysisReason}` : ''}
          {item.cooldownUntil > 0 ? ` · ${new Date(item.cooldownUntil).toISOString()}` : ''}
        </p>
      ))}
      <section className="overflow-hidden rounded-xl border bg-card" aria-label={copy.history}>
        <header className="flex items-center gap-2 border-b px-5 py-4">
          <FlaskConical className="size-4 text-muted-foreground" />
          <h3 className="text-sm font-semibold">{copy.history}</h3>
        </header>
        {page.items.length === 0 ? (
          <div className="px-4 py-10">
            <Empty title={t('improvements.empty')} />
          </div>
        ) : (
          <ul className="divide-y">
            {page.items.map((item) => (
              <li
                key={item.id}
                className="space-y-2 px-5 py-4 transition-colors hover:bg-accent/40"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <a
                    className="inline-flex items-center gap-2 font-medium hover:underline"
                    href={href(item.id)}
                  >
                    {item.id}
                    <ArrowUpRight aria-hidden="true" className="size-3.5 text-muted-foreground" />
                  </a>{' '}
                  <span className="rounded-full border bg-muted/40 px-2.5 py-1 text-xs">
                    {t(`improvements.stages.${item.stage}`)}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {item.pipeline} · {t('improvements.updated')}:{' '}
                  <time dateTime={new Date(item.updatedAt).toISOString()}>
                    {new Date(item.updatedAt).toLocaleString(i18n.language)}
                  </time>
                </p>
                {item.reason && (
                  <p className="text-sm text-muted-foreground">
                    {improvementReason(i18n.language, item.reason.code)}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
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
      className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground"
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

function ResearchSummary({ summary }: { summary: ImprovementListView['summary'] }) {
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
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      {(Object.keys(keys) as (keyof typeof keys)[]).map((key) => (
        <div
          key={key}
          className={`flex flex-col-reverse gap-2 rounded-xl border p-4 ${key === 'awaitingDecision' ? 'border-primary/30 bg-primary/5' : 'bg-card'}`}
        >
          <dt className="text-xs text-muted-foreground">{t(`improvements.${keys[key]}`)}</dt>
          <dd className="text-2xl font-semibold tracking-tight tabular-nums">{summary[key]}</dd>
        </div>
      ))}
    </dl>
  );
}
