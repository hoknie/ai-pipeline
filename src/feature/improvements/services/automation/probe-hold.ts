import type { ProbeAutomationDependencies } from './probes.ts';
import { isAppError } from '../../../../platform/errors/index.ts';

/** An exact ownership check at issuance, never a pipeline-wide approximation. */
export function probeIssuanceHold(
  deps: ProbeAutomationDependencies,
  experimentId: string,
): string | null {
  const intent = deps.repository.byExperiment(experimentId);
  if (!intent) return 'improvement_owner_missing';
  if (intent.status === 'cancelled' || intent.status === 'done') return `intent:${intent.status}`;
  let state;
  try {
    state = deps.state.show({ repository: intent.repository, id: intent.improvementId }).state;
  } catch (error) {
    if (isAppError(error) && error.code === 'improvements.missing')
      return 'improvement_owner_missing';
    throw error;
  }
  if (state.stage !== 'probing' && state.stage !== 'candidate') return `stage:${state.stage}`;
  const candidate = state.entities.find(
    (entity) => entity.kind === 'candidate' && entity.id === intent.candidateId,
  );
  if (!candidate || candidate.kind !== 'candidate' || !candidate.provenance)
    return 'candidate_missing';
  const policy = deps.policy.resolve(intent);
  if (policy.unavailableReason)
    return typeof policy.unavailableReason === 'string'
      ? policy.unavailableReason
      : policy.unavailableReason.code;
  if (policy.mode !== 'automatic_probes') return 'automatic_probes_disabled';
  if (!policy.changes?.includes(candidate.provenance.target.changeKind))
    return 'change_kind_disabled';
  return null;
}
