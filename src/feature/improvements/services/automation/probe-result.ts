import type { ImprovementStateService } from '../state.ts';
import type { ImprovementState, ProbeIntent } from '../../types/index.ts';
import type { ProbeExperimentOutcome } from '../../ports/index.ts';

export function recordProbeStart(
  service: ImprovementStateService,
  record: ProbeIntent,
  state: ImprovementState,
  revision: string,
): void {
  const candidate = state.entities.find(
    (entity) => entity.kind === 'candidate' && entity.id === record.candidateId,
  )!;
  service.record({
    id: state.id,
    repository: state.repository,
    pipeline: state.pipeline,
    expectedRevision: state.rev,
    policyRevision: revision,
    eventId: `probe:${record.experimentId}`,
    event: {
      type: 'probe',
      entity: {
        kind: 'experiment',
        id: `experiment:${record.experimentId}`,
        improvementId: state.id,
        repository: state.repository,
        pipeline: state.pipeline,
        rev: state.rev + 1,
        policyRevision: revision,
        sourceVersions: candidate.sourceVersions,
        sourceRootIds: candidate.sourceRootIds,
        candidateId: candidate.id,
        sourceRootId: record.plan!.rootRunId,
        runExperimentId: record.experimentId,
        admissionId: record.experimentId,
      },
    },
    intent: {
      id: `probe-intent:${record.experimentId}`,
      kind: 'probe',
      payload: { intentId: record.id, experimentId: record.experimentId },
    },
  });
}

/** Resume from the durable evaluation, never replay an event with a new expected revision. */
export function recordProbeResult(
  service: ImprovementStateService,
  record: ProbeIntent,
  state: ImprovementState,
  outcome: ProbeExperimentOutcome | null,
  revision: string,
  suppressed?: (state: ImprovementState) => boolean,
): void {
  let evaluated = state;
  const scope = { id: state.id, repository: state.repository, pipeline: state.pipeline };
  if (state.stage === 'probing') {
    if (!outcome) return;
    evaluated = service.record({
      ...scope,
      expectedRevision: state.rev,
      policyRevision: revision,
      eventId: `evaluate:${record.experimentId}`,
      event: { type: 'evaluate', outcome: outcome.outcome, comparisonRef: outcome.comparisonRef },
    });
  }
  const evaluation = evaluated.evaluation!;
  const command = {
    ...scope,
    expectedRevision: evaluated.rev,
    policyRevision: revision,
  };
  if (evaluation.outcome !== 'positive') {
    service.record({
      ...command,
      eventId: `conclude:${record.experimentId}`,
      event: { type: 'conclude', outcome: evaluation.outcome },
    });
    return;
  }
  const candidate = evaluated.entities.find(
    (entity) => entity.kind === 'candidate' && entity.id === record.candidateId,
  )!;
  if (suppressed?.(evaluated)) {
    service.failCurrent(scope, `suppressed:${record.experimentId}`, {
      code: 'improvements.suppressed',
    });
    return;
  }
  const experiment = evaluated.entities.find(
    (entity) => entity.kind === 'experiment' && entity.id === `experiment:${record.experimentId}`,
  )!;
  service.record({
    ...command,
    eventId: `propose:${record.experimentId}`,
    event: {
      type: 'propose',
      entity: {
        kind: 'proposal',
        ...scope,
        id: `proposal:${record.experimentId}`,
        improvementId: state.id,
        rev: evaluated.rev + 1,
        policyRevision: revision,
        sourceVersions: candidate.sourceVersions,
        sourceRootIds: experiment.sourceRootIds,
        experimentId: experiment.id,
        comparisonRef: evaluation.comparisonRef,
        recommendation: 'positive',
      },
    },
  });
}
