import { conflict, isAppError } from '../../../../platform/errors/index.ts';
import type { DecisionBinding, DecisionPreview } from '../../types/decisions.ts';
import { buildDecisionPreview, decisionBinding, decisionDigest } from './preview.ts';
import type { DecisionDependencies } from './service.ts';

export async function showDecisionPreview(
  deps: DecisionDependencies,
  binding: Omit<DecisionBinding, 'plan'>,
): Promise<DecisionPreview> {
  if (binding.state.stage !== 'awaiting_decision')
    throw conflict('improvements.decision', 'Proposal is no longer awaiting decision');
  try {
    return await buildDecisionPreview(
      decisionBinding(deps.repository, deps.state, deps.probes, {
        repository: binding.repository,
        proposalId: binding.proposal.id,
      }),
      deps.comparison,
      deps.editor,
    );
  } catch (error) {
    const staleReason = previewFailure(error);
    const shown = deps.previews.latest(binding.proposal.id, binding.state.rev);
    if (shown?.repository === binding.repository && shown.pipeline === binding.pipeline)
      return {
        ...shown,
        // A legacy rejection-only row is not evidence of a checked scoped projection.
        diff: shown.rejectionOnly ? '' : shown.diff,
        rejectionOnly: true,
        staleReason,
      };
    // No checked scoped projection exists. Keep a rejection binding, but never expose
    // the internal candidate splice (which can contain entire configuration snapshots).
    const candidate = binding.candidate;
    const value = {
      repository: binding.repository,
      pipeline: binding.pipeline,
      file: `candidate:${candidate.id}`,
      step: candidate.provenance!.target.step,
      sourceKind: 'managed' as const,
      rejectionOnly: true,
      staleReason,
      before: candidate.baseDigest,
      after: candidate.resultDigest,
      beforeSnapshot: candidate.baseSnapshot,
      afterSnapshot: candidate.resultSnapshot,
      diff: '',
      sourceVersions: candidate.sourceVersions,
      operation: candidate.provenance!.operation,
      proposalId: binding.proposal.id,
      improvementId: binding.state.id,
      expectedRevision: binding.state.rev,
      evidence: candidate.provenance!.evidence,
      comparisonRef: binding.proposal.comparisonRef,
    };
    return { ...value, previewDigest: decisionDigest(value) };
  }
}

/** Only owner-declared, snapshot-free diagnostics can cross the preview boundary. */
function previewFailure(error: unknown): string {
  if (isAppError(error)) {
    if (
      error.code === 'improvements.comparison' &&
      [
        'Candidate recommendation unavailable: experiment is unfinished',
        'Candidate recommendation unavailable: checks are unknown',
        'Candidate recommendation unavailable: safe strict advantage is not proven',
        'Candidate recommendation unavailable: significant candidate victory is not proven',
      ].includes(error.message)
    )
      return `${error.code}: ${error.message}`;
    const messages: Record<string, string> = {
      'improvements.evidence': 'Verified proposal evidence unavailable',
      'improvements.comparison': 'Finished safe candidate recommendation required',
      'improvements.comparison_stale': 'Experiment input does not match the admitted plan',
      'improvements.source_stale': 'Configuration sources changed; your edits were preserved',
      'improvements.source_unavailable': 'Configuration sources could not be verified',
      'improvements.projection_invalid': 'Approved fields do not reproduce the tested candidate',
      'improvements.projection': 'Preview does not match the tested candidate',
    };
    if (messages[error.code]) return `${error.code}: ${messages[error.code]}`;
    if (
      error.code === 'improvements.config_invalid' &&
      error.message.length <= 1700 &&
      /^Configuration is invalid(?: \(swarm[\w.\[\], -]*\))?$/.test(error.message)
    )
      return `${error.code}: ${error.message}`;
  }
  return 'improvements.verification_unavailable: The candidate cannot be verified for publication';
}
