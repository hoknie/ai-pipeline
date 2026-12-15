import { X } from 'lucide-react';
import { taskNumber } from '../../../shared/lib/format.ts';
import { Button } from '../../../shared/ui/forms/button.tsx';
import { SheetClose, SheetContent, SheetTitle } from '../../../shared/ui/overlays/sheet.tsx';
import { useTranslation } from 'react-i18next';
import { useContext, useState } from 'react';
import { QueueMentionTargetContext } from '../../../shared/ui/forms/mentions/TaskMentions.tsx';
import { Markdown } from '../../../shared/ui/layout/Markdown.tsx';

import { formatRoute } from '../../../shared/lib/nav/route.ts';
import type { QueueItemView } from '../../../shared/api/types.ts';
import { Alert } from '../../../shared/ui/feedback/alert.tsx';
import { QueueForm, type QueueDraft } from '../QueueForm.tsx';
import { LinkChips, linkTargets } from '../../runs/index.ts';
import type { ItemScope } from './itemScope.ts';
import { itemLabel } from './itemText.ts';
import { useQueueLinks } from './links.tsx';
import type { useQueueActions } from './useQueueActions.ts';

export function EditSheet({
  scope,
  item,
  editing,
  actions,
  onDraft,
}: {
  scope: ItemScope;
  item: QueueItemView;
  editing: QueueDraft;
  actions: ReturnType<typeof useQueueActions>;
  onDraft: (key: string, draft: QueueDraft | null) => void;
}) {
  const { t } = useTranslation();
  const { others } = useQueueLinks();
  const [original] = useState(() => ({ ...item, links: item.links.map((link) => ({ ...link })) }));
  const queue = scope.queueOf(item);
  return (
    <SheetContent
      side="right"
      aria-describedby={undefined}
      className="w-full max-w-full gap-0 p-0 md:w-[max(50vw,30rem)]"
    >
      <header className="flex items-center gap-2 border-b px-4 py-3">
        <span className="font-mono text-sm text-muted-foreground">{taskNumber(item.number)}</span>
        <SheetTitle className="min-w-0 flex-1 truncate text-base" title={itemLabel(item, t)}>
          {itemLabel(item, t)}
        </SheetTitle>
        <SheetClose asChild>
          <Button variant="ghost" size="icon" aria-label={t('common.close')}>
            <X aria-hidden />
          </Button>
        </SheetClose>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-5 sm:px-5">
        <QueueForm
          stickyActions
          idPrefix={`edit-${item.id}`}
          draft={editing}
          pipelines={scope.pipelinesOf(item)}
          repository={queue.repository}
          api={scope.apiOf(item)}
          autoDeliverDefault={queue.autoDeliver}
          deliveryModeDefault={queue.deliveryMode}
          linkChoices={(kind) =>
            linkTargets(
              kind,
              queue,
              scope.runs,
              (other) => itemLabel(other, t),
              original,
              others.filter((other) => other.repository !== queue.repository),
            )
          }
          locked={item.run !== null}
          returnedRun={item.run}
          submitLabel={t('queue.list.save')}
          onDraft={(draft) => onDraft(`edit:${item.id}`, draft)}
          onCancel={() => onDraft(`edit:${item.id}`, null)}
          onSubmit={(fields) => actions.edit(item, fields)}
        />
      </div>
    </SheetContent>
  );
}

/** Under a row: the predecessors, a start error and the started run. */
export function RowDetails({
  scope,
  item,
  editing,
  actions,
}: {
  scope: ItemScope;
  item: QueueItemView;
  editing: boolean;
  actions: ReturnType<typeof useQueueActions>;
}) {
  const { t } = useTranslation();
  const { started } = actions;
  const { openProject } = useQueueLinks();
  const queue = scope.queueOf(item);
  const target = useContext(QueueMentionTargetContext);
  const opened = target?.id === item.id && target.repository === queue.repository;
  return (
    <>
      {opened && !editing ? (
        <div className="mt-2 rounded-md border p-3">
          {item.groups?.length ? (
            item.groups.map((group, index) => (
              <section key={index}>
                {group.title ? <h4 className="font-semibold">{group.title}</h4> : null}
                <Markdown text={group.task} mentions />
              </section>
            ))
          ) : (
            <Markdown text={item.task ?? ''} mentions />
          )}
        </div>
      ) : null}
      {item.links.length > 0 || item.linkedBy.length > 0 ? (
        <div
          className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-[3.25rem] text-xs"
          data-dependencies=""
        >
          <LinkChips
            links={item.links}
            linkedBy={item.linkedBy}
            repository={queue.repository}
            onProject={openProject}
          />
        </div>
      ) : null}
      {item.error ? (
        <Alert variant="destructive" className="mt-2">
          {t('queue.list.startFailed', { error: item.error })}
        </Alert>
      ) : null}
      {started?.item === item.id ? (
        <p className="mt-2 text-sm">
          {t('queue.list.startedRun')}{' '}
          <a
            className="text-primary underline"
            href={formatRoute({
              view: 'runs',
              run: started.runId,
              group: null,
              step: null,
              tab: null,
            })}
          >
            {t('queue.list.run', { id: started.runId })}
          </a>
        </p>
      ) : null}
    </>
  );
}
