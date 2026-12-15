import { useTranslation } from 'react-i18next';
import { useState } from 'react';

import type { Api } from '../../../shared/api/api.ts';
import { repairOf } from '../../../shared/api/observerTypes.ts';
import type { GroupRow, RunView, SystemStepRow } from '../../../shared/api/types.ts';
import { Alert } from '../../../shared/ui/feedback/alert.tsx';
import { PipelineBadge } from '../../../shared/ui/feedback/PipelineBadge.tsx';
import {
  AuthorBadge,
  ProviderBadge,
  VariantBadge,
} from '../../../shared/ui/feedback/VariantBadge.tsx';
import { TagPicker } from '../../tags/index.ts';
import { RunTitle } from './RunTitle.tsx';
import { RunSteps } from './RunSteps.tsx';
import { RunSummary } from './RunSummary.tsx';
import { MoreMenu, RunButtons, RunWarnings } from './RunHeaderParts.tsx';
import {
  useRetryFailed,
  useRunDelivery,
  useRunHold,
  useRunObserver,
  useRunTags,
} from './useRunHeader.ts';

import { ForceDeliverDialog } from './ApplyDialog.tsx';
import { useRunCleanup } from './cleanup/index.ts';
import { useRunProviderSwitch } from './provider/index.ts';
import { useRunVariantSwitch } from './variant/index.ts';
import { useAccess } from '../../../shared/lib/access/useAccess.ts';
import { formatRoute } from '../../../shared/lib/nav/route.ts';
import { improvementsRoute } from '../../../shared/lib/nav/improvementsRoute.ts';
import { RunLinks, type RunLinkChoices } from '../links/RunLinks.tsx';
import { useImprovementAvailability } from '../../../shared/lib/improvements/availability.tsx';

function RunInfo({
  run,
  api,
  tags,
}: {
  run: RunView;
  api: Api;
  tags: ReturnType<typeof useRunTags>;
}) {
  const { t } = useTranslation();
  const improvementsEnabled = useImprovementAvailability().status === 'enabled';
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <RunTitle run={run} api={api} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <PipelineBadge id={run.pipeline} name={run.pipelineName} />
        <VariantBadge id={run.variant} name={run.variantName} />
        <ProviderBadge provider={run.provider} name={run.providerName} />
        <AuthorBadge author={run.author} createdBySystem={run.createdBySystem} />
        {improvementsEnabled ? (
          <a
            className="text-xs text-primary underline"
            href={formatRoute(
              improvementsRoute({
                project: run.repository,
                pipeline: run.pipeline,
                sourceRun: run.id,
                period: 'all',
              }),
            )}
          >
            {t('nav.improvements')}
          </a>
        ) : null}
      </div>
      {run.name ? <div className="font-mono text-xs text-muted-foreground">{run.name}</div> : null}
      <div className="flex flex-col gap-1">
        <TagPicker
          label={t('runs.header.tags')}
          selected={tags.runTagIds}
          repository={run.repository}
          onChange={(ids, fresh) => void tags.changeTags(ids, fresh)}
          api={api}
          allowCreate
          disabled={tags.tagging}
          hideLinked
        />
        {tags.tagError ? <Alert variant="destructive">{tags.tagError}</Alert> : null}
      </div>
    </>
  );
}

export interface RunHeaderProps {
  run: RunView;
  api: Api;
  now: number;
  onError: (message: string) => void;
  /** Opens a group or a system step of the run. */
  onSelect?: (slug: string) => void;
  /** Delivers the run and reports the outcome; without it the header only calls `apply`. */
  onDeliver?: (force: boolean) => Promise<unknown>;
  /** Opens a new task as a child of the run; without it the menu has no such item. */
  onSubtask?: (run: RunView) => void;
  /** Receives the header element, to know when it is scrolled out of view. */
  headerRef?: (element: HTMLElement | null) => void;
  /** The open group or system step; its status joins the statuses of the summary. */
  entry?: GroupRow | SystemStepRow | null;
  linkChoices?: RunLinkChoices | undefined;
  onOpenProject?: ((path: string) => void) | undefined;
}

export function RunHeader({
  run,
  api,
  now,
  onError,
  onSelect,
  onDeliver,
  onSubtask,
  headerRef,
  entry = null,
  linkChoices,
  onOpenProject,
}: RunHeaderProps) {
  const { t } = useTranslation();
  const repair = repairOf(run);
  const hold = useRunHold(run, api, onError);
  const observer = useRunObserver(run, api);
  const tags = useRunTags(run, api);
  const retry = useRetryFailed(run, api, onError);
  const access = useAccess(api, run.repository);
  const delivery = useRunDelivery(run, api, onError, onDeliver, access);
  const cleanup = useRunCleanup(run, api, onError, access);
  const [linksOpen, setLinksOpen] = useState(false);
  const variantSwitch = useRunVariantSwitch(run, api);
  const providerSwitch = useRunProviderSwitch(run, api);
  return (
    <header ref={headerRef} aria-label={t('runs.header.label')} className="@container border-b p-4">
      <div className="flex flex-col gap-4 @3xl:flex-row @3xl:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <RunInfo run={run} api={api} tags={tags} />
          <RunWarnings run={run} repair={repair} />
          <div className="flex flex-wrap items-center gap-2">
            <RunButtons
              run={run}
              repair={repair}
              observer={observer}
              hold={hold}
              delivery={delivery}
            />
            <RunSteps run={run} api={api} onError={onError} />
            <MoreMenu
              run={run}
              retry={retry}
              delivery={delivery}
              cleanup={cleanup}
              onSubtask={onSubtask}
              onAddLink={linkChoices ? () => setLinksOpen(true) : undefined}
              onChangeVariant={variantSwitch.open}
              onChangeProvider={providerSwitch.open}
            />
          </div>
        </div>
        <RunSummary
          run={run}
          now={now}
          entry={entry}
          onSelect={onSelect}
          api={api}
          onError={onError}
        />
      </div>
      <RunLinks
        run={run}
        api={api}
        choices={linkChoices}
        open={linksOpen}
        onOpenChange={setLinksOpen}
        onProject={onOpenProject}
      />
      {variantSwitch.dialog}
      {providerSwitch.dialog}
      <ForceDeliverDialog run={run} api={api} delivery={delivery} />
    </header>
  );
}
