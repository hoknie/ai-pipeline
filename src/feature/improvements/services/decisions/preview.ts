import { createHash } from 'node:crypto';
import { conflict, invalid, notFound } from '../../../../platform/errors/index.ts';
import { canonical } from '../../types/canonical.ts';
import type { DecisionBinding, DecisionPreview } from '../../types/decisions.ts';
import type { ImprovementDecisionsRepository } from '../../repositories/decisions.ts';
import type { ProbeIntentsRepository } from '../../repositories/probe-intents.ts';
import type { ImprovementStateService } from '../state.ts';
import type {
  ImprovementDecisionComparisonPort,
  ImprovementDecisionEditorPort,
} from '../../ports/decisions.ts';

export const decisionDigest = (value: unknown) =>
  createHash('sha256').update(canonical(value)).digest('hex');

export function decisionBinding(
  repository: ImprovementDecisionsRepository,
  stateService: ImprovementStateService,
  probes: ProbeIntentsRepository,
  scope: { repository: string; proposalId: string },
): DecisionBinding {
  const binding = decisionSubjectBinding(repository, stateService, scope);
  const record = probes.byExperiment(binding.experiment.runExperimentId);
  if (
    !record?.plan ||
    record.candidateId !== binding.candidate.id ||
    record.comparisonRef !== binding.proposal.comparisonRef ||
    binding.state.evaluation?.outcome !== 'positive' ||
    binding.state.evaluation.comparisonRef !== binding.proposal.comparisonRef
  )
    throw invalid('improvements.evidence', 'Verified proposal evidence unavailable');
  return { ...binding, plan: record.plan };
}

/** Identity and scope survive loss of acceptance evidence; rejection needs no new experiment. */
export function decisionSubjectBinding(
  repository: ImprovementDecisionsRepository,
  stateService: ImprovementStateService,
  scope: { repository: string; proposalId: string },
): Omit<DecisionBinding, 'plan'> {
  const row = repository.proposal(scope.proposalId);
  if (!row) throw notFound('improvements.proposal', 'Proposal not found');
  const state = stateService.show({ repository: scope.repository, id: row.improvement_id }).state;
  const proposal = state.entities
    .filter((e) => e.kind === 'proposal')
    .find((e) => e.id === scope.proposalId);
  const experiment = state.entities
    .filter((e) => e.kind === 'experiment')
    .find((e) => e.id === proposal?.experimentId);
  const candidate = state.entities
    .filter((e) => e.kind === 'candidate')
    .find((e) => e.id === experiment?.candidateId);
  const hypothesis = state.entities
    .filter((e) => e.kind === 'hypothesis')
    .find((e) => e.id === candidate?.hypothesisId);
  if (!proposal || !experiment || !candidate?.provenance || !hypothesis)
    throw invalid('improvements.evidence', 'Verified proposal evidence unavailable');
  return {
    repository: state.repository,
    pipeline: state.pipeline,
    state,
    proposal,
    experiment,
    candidate,
    hypothesis,
  };
}

export async function buildDecisionPreview(
  binding: DecisionBinding,
  comparison: ImprovementDecisionComparisonPort,
  editor: ImprovementDecisionEditorPort,
): Promise<DecisionPreview> {
  if (binding.state.stage !== 'awaiting_decision')
    throw conflict('improvements.decision', 'Proposal is no longer awaiting decision');
  const result = await comparison.verify(binding);
  if (
    result.comparisonRef !== binding.proposal.comparisonRef ||
    !result.finished ||
    result.outcome !== 'positive' ||
    result.winner !== 'candidate' ||
    result.decisivePairs < 6 ||
    !Number.isFinite(result.pValue) ||
    result.pValue >= 0.05 ||
    result.pValue < 0 ||
    !result.allPairsStrictlyBetter ||
    !result.allChecksKnown
  )
    throw invalid(
      'improvements.comparison',
      !result.finished
        ? 'Candidate recommendation unavailable: experiment is unfinished'
        : !result.allChecksKnown
          ? 'Candidate recommendation unavailable: checks are unknown'
          : !result.allPairsStrictlyBetter || result.outcome === 'unsafe'
            ? 'Candidate recommendation unavailable: safe strict advantage is not proven'
            : 'Candidate recommendation unavailable: significant candidate victory is not proven',
    );
  const edit = await editor.preview(binding);
  if (
    edit.sourceKind !== 'managed' ||
    edit.repository !== binding.repository ||
    edit.pipeline !== binding.pipeline ||
    canonical(edit.operation) !== canonical(binding.candidate.provenance!.operation)
  )
    throw invalid('improvements.projection', 'Preview does not match the tested candidate');
  const value = {
    ...edit,
    proposalId: binding.proposal.id,
    improvementId: binding.state.id,
    expectedRevision: binding.state.rev,
    evidence: binding.candidate.provenance!.evidence,
    comparisonRef: binding.proposal.comparisonRef,
  };
  return { ...value, previewDigest: decisionDigest(value) };
}
