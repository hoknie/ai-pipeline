import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ImprovementsApi } from '../../../shared/api/catalog/improvementsApi.ts';
import type { ImprovementDetailView } from '../../../../../src/presentation/ipc/contract/index.ts';
import { ResearchEvidence, ResearchTimeline } from './ResearchEvidence.tsx';
import { Alert } from '../../../shared/ui/feedback/alert.tsx';
import { Button } from '../../../shared/ui/forms/button.tsx';
import { DecisionPanel } from '../DecisionPanel.tsx';
import { ResearchResources } from './ResearchResources.tsx';
import { ResearchComparison } from './ResearchComparison.tsx';

export function ResearchDetail({
  api,
  detail,
  refresh,
  readError,
}: {
  api: ImprovementsApi;
  detail: ImprovementDetailView;
  refresh: () => Promise<boolean>;
  readError?: string;
}) {
  const { t } = useTranslation();
  const { state, research } = detail;
  const status = useRef<HTMLParagraphElement>(null);
  const proposal = state.entities.findLast((entity) => entity.kind === 'proposal');
  const { error, busy, command, retry } = useResearchCommand(api, state, refresh, () =>
    status.current?.focus(),
  );
  const acceptanceBlocked =
    readError ||
    error ||
    (busy ? t('improvements.loading') : undefined) ||
    (!research.actions.accept ? (research.actions.reason ?? state.stage) : undefined);
  return (
    <article className="min-w-0 space-y-4 [overflow-wrap:anywhere]" aria-label={state.id}>
      <header>
        <h2>
          {state.id} · {state.pipeline}
        </h2>
        <p role="status" tabIndex={-1} ref={status}>
          {t(`improvements.stages.${state.stage}`)} · {t('improvements.version')} {state.rev}
        </p>
      </header>
      {error && (
        <Alert variant="destructive">
          {error}
          <Button onClick={() => void retry()}>{t('improvements.retry')}</Button>
        </Alert>
      )}
      <p>
        {t('improvements.scope')}: {state.repository} / {state.pipeline}
      </p>
      <WaitingReason state={state} fallback={research.actions.reason} />
      <ResearchEvidence detail={detail} />
      <ResearchComparison research={research} />
      <ResearchResources resources={detail.resources} />
      <ResearchTimeline detail={detail} />
      <p>{t('improvements.pauseHint')}</p>
      <div className="flex gap-2">
        {research.actions.pause && (
          <Button disabled={busy} onClick={() => void command('pause')}>
            {t('improvements.pause')}
          </Button>
        )}
        {research.actions.cancel && (
          <Button variant="destructive" disabled={busy} onClick={() => void command('cancel')}>
            {t('improvements.cancel')}
          </Button>
        )}
      </div>
      {acceptanceBlocked && <p>{t('improvements.noAcceptance', { reason: acceptanceBlocked })}</p>}
      {proposal && (
        <DecisionPanel
          api={api}
          repository={state.repository}
          proposalId={proposal.id}
          refreshKey={state.rev}
          embedded
          allowReject={research.actions.reject}
          acceptanceBlocked={acceptanceBlocked}
          onCommitted={() => void refresh().then(() => status.current?.focus())}
        />
      )}
    </article>
  );
}

function WaitingReason({
  state,
  fallback,
}: {
  state: ImprovementDetailView['state'];
  fallback: string | null;
}) {
  const { t } = useTranslation();
  if (!state.reason && !fallback) return null;
  return (
    <p>
      {t('improvements.waiting')}: {state.reason?.code ?? fallback}
      {state.reason?.used !== undefined &&
        ` · ${state.reason.used} / ${state.reason.limit ?? t('improvements.unknown')}`}
      {state.reason?.nextAt !== undefined && ` · ${new Date(state.reason.nextAt).toISOString()}`}
    </p>
  );
}

function useResearchCommand(
  api: ImprovementsApi,
  state: ImprovementDetailView['state'],
  refresh: () => Promise<boolean>,
  onConfirmed: () => void,
) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const retry = async () => {
    if (await refresh()) setError('');
  };
  const command = async (kind: 'pause' | 'cancel') => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      if (kind === 'pause') await api.improvementPause(state.repository, state.id, state.rev);
      else await api.improvementCancel(state.repository, state.id, state.rev);
      if (await refresh()) onConfirmed();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return { error, busy, command, retry };
}
