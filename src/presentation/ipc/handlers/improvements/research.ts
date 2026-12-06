import type { ImprovementState } from '../../../../feature/improvements/types/index.ts';
import type { IpcContext } from '../types.ts';
import { canReadImprovement, canActOnImprovement } from './access.ts';

async function readComparison(state: ImprovementState, context: IpcContext) {
  const { services } = context;
  const experiment = state.entities.findLast((e) => e.kind === 'experiment');
  const runIds =
    services.improvements.probes
      ?.status(state.id)
      .flatMap((p) => p.runIds?.map((r) => r.runId) ?? []) ?? [];
  if (
    !experiment ||
    !canReadImprovement({ repository: state.repository, sourceRootIds: runIds }, context)
  )
    return null;
  try {
    const comparison =
      (await services.improvementResearchComparison?.(
        experiment.runExperimentId,
        state.repository,
      )) ?? null;
    if (!comparison) return null;
    const sourceRootIds = comparison.pairs.flatMap((p) =>
      [p.baselineRunId, p.candidateRunId].filter((id): id is string => id !== null),
    );
    return canReadImprovement({ repository: state.repository, sourceRootIds }, context)
      ? comparison
      : null;
  } catch {
    return null;
  }
}

export async function researchView(state: ImprovementState, context: IpcContext) {
  const { services, actor } = context;
  const candidate = state.entities.findLast((e) => e.kind === 'candidate');
  const proposal = state.entities.findLast((e) => e.kind === 'proposal');
  const terminal = [
    'accepted',
    'rejected',
    'cancelled',
    'stale',
    'failed',
    'insufficient',
    'unsafe',
  ].includes(state.stage);
  const canControl = canActOnImprovement(
    state.repository,
    state.pipeline,
    'improvement.cancel',
    context,
  );
  let diff: string | null = null;
  let accept = false;
  let reject = false;
  let reason: string | null = state.reason?.code ?? null;
  if (proposal && state.stage === 'awaiting_decision' && services.improvements.decisions) {
    try {
      const preview = await services.improvements.decisions.preview(
        { repository: state.repository, proposalId: proposal.id },
        services.improvementDecisionContexts.read(actor),
      );
      diff = preview.rejectionOnly ? null : preview.diff;
      const canWrite = canActOnImprovement(
        state.repository,
        preview.pipeline,
        'config.write',
        context,
      );
      accept =
        state.stage === 'awaiting_decision' &&
        !preview.rejectionOnly &&
        !preview.staleReason &&
        canWrite;
      reject = state.stage === 'awaiting_decision' && canWrite;
      reason = preview.staleReason ?? reason;
    } catch {
      reason = 'decision_preview_unavailable';
    }
  }
  const comparison = await readComparison(state, context);
  return {
    evidence: [...new Set(state.entities.flatMap((e) => e.sourceRootIds))],
    diff,
    baseline: candidate ? { id: 'baseline', digest: candidate.baseDigest } : null,
    candidate: candidate ? { id: candidate.id, digest: candidate.resultDigest } : null,
    comparison,
    actions: {
      pause: canControl && !terminal && !['paused', 'waiting'].includes(state.stage),
      cancel: canControl && !terminal,
      accept,
      reject,
      reason: reason ?? (accept ? null : 'positive_confirmed_preview_required'),
    },
  };
}
