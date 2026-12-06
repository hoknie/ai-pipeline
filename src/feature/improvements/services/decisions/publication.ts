import { conflict } from '../../../../platform/errors/index.ts';
import { canonical } from '../../types/canonical.ts';
import type { DecisionBinding, DecisionReceipt } from '../../types/decisions.ts';
import type { DecisionDependencies } from './service.ts';
import { candidateSuppression, suppressionOperation } from '../generation/suppression.ts';
import { replayLocked } from './replay.ts';

function verifyAncestry(deps: DecisionDependencies, receipt: DecisionReceipt) {
  const physical = (versions: Record<string, string>) =>
    canonical(
      Object.fromEntries(Object.entries(versions).filter(([key]) => !key.startsWith('managed:'))),
    );
  // Drifted layers remain in the audit log, but are not part of the effective base.
  const active = deps.repository
    .active(receipt.preview.repository)
    .filter(
      (overlay) => physical(overlay.sourceVersions) === physical(receipt.preview.sourceVersions),
    );
  const expected = Object.fromEntries(active.map((o) => [`managed:${o.decisionId}`, o.after]));
  const provided = Object.fromEntries(
    Object.entries(receipt.preview.sourceVersions).filter(([k]) => k.startsWith('managed:')),
  );
  if (canonical(expected) !== canonical(provided))
    throw conflict('improvements.target', 'Managed configuration version is stale');
}

export function publishDecision(
  deps: DecisionDependencies,
  binding: Omit<DecisionBinding, 'plan'>,
  receipt: DecisionReceipt,
  fingerprint: string,
  outcome: 'accepted' | 'rejected',
) {
  const { candidate, state, hypothesis } = binding;
  const preview = receipt.preview;
  let committed = receipt;
  deps.state.record(
    {
      id: state.id,
      repository: state.repository,
      pipeline: state.pipeline,
      expectedRevision: receipt.expectedRevision,
      policyRevision: state.policyRevision,
      eventId: receipt.id,
      event: {
        type: 'decide',
        entity: {
          kind: 'decision',
          id: receipt.id,
          improvementId: state.id,
          repository: state.repository,
          pipeline: state.pipeline,
          rev: state.rev + 1,
          policyRevision: state.policyRevision,
          sourceVersions: candidate.sourceVersions,
          sourceRootIds: candidate.sourceRootIds,
          proposalId: receipt.proposalId,
          actor: receipt.actor,
          at: receipt.at,
          outcome,
          shownDigest: candidate.resultDigest,
          shownRevision: receipt.expectedRevision,
        },
      },
    },
    () => {
      if (receipt.action === 'accept') deps.editor.verify(preview);
      deps.repository.writeReceipt(receipt, fingerprint);
      if (receipt.action === 'accept') {
        if (
          candidateSuppression(
            deps.generation,
            hypothesis,
            deps.suppressionThreshold?.(hypothesis) ?? Number.MAX_SAFE_INTEGER,
            candidate.provenance!.operation,
          ).blocked
        )
          throw conflict('improvements.suppressed', 'Candidate is suppressed by a prior rejection');
        verifyAncestry(deps, receipt);
        deps.repository.writeOverlay({
          ...preview,
          decisionId: receipt.id,
          revision: state.rev + 1,
        });
      } else
        deps.generation.writeSuppression(
          receipt.id,
          canonical([state.repository, state.pipeline]),
          hypothesis.patternId!,
          suppressionOperation(hypothesis, candidate.provenance!.operation),
          hypothesis.evidenceRootIds ?? hypothesis.sourceRootIds,
        );
    },
    () => {
      const prior = replayLocked(deps, receipt, fingerprint);
      if (!prior) return undefined;
      committed = prior;
      return deps.state.show({ repository: state.repository, id: state.id }).state;
    },
  );
  return committed;
}
