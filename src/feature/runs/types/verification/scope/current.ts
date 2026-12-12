import type { Attempt } from '../../attempt.ts';
import type { Group } from '../../group.ts';
import type { RunState } from '../../run.ts';
import { singleUnitScope, singleUnitView } from '../../unit/index.ts';
import type { VerificationScope } from '../receipt.ts';
import { rejected } from '../../../../../platform/errors/index.ts';

/** Catalogue revision and accepted unit revisions are independent identities. */
export function currentVerificationScope(
  state: RunState,
  group: Group,
  attempt: Attempt,
): VerificationScope {
  const unit = singleUnitScope(state, group, attempt);
  if (
    !unit &&
    (group.singleUnit?.stepId === attempt.stepId || state.run.singleUnit?.stepId === attempt.stepId)
  )
    throw rejected('singleUnit admission is missing for verification');
  return {
    runId: state.run.id,
    groupId: group.slug,
    stepId: attempt.stepId,
    unitId: unit?.unitId ?? attempt.stepId,
    attemptSeq: attempt.seq,
    generation: attempt.generation,
    revision: attempt.input.review!.verification!.revision,
    inputRev: unit?.inputRev ?? JSON.stringify(attempt.input.review!.revision),
    ...(unit ? { planRevision: unit.planRevision, unitRevision: unit.unitRevision } : {}),
    scope: 'final',
  };
}

/** Preserve old fingerprints byte-for-byte when no accepted plan was recorded. */
export function verificationInputRevisions(
  scope: Pick<VerificationScope, 'revision' | 'inputRev' | 'planRevision' | 'unitRevision'>,
) {
  return {
    checkCatalogRevision: scope.revision,
    planRevision: scope.planRevision ?? scope.inputRev,
    ...(scope.planRevision === undefined
      ? {}
      : {
          unitRevision: scope.unitRevision,
          inputRev: scope.inputRev,
        }),
  };
}

/** Historical checks remain readable, but cannot become current evidence for another unit. */
export function verificationUnitIsCurrent(group: Group, scope: VerificationScope): boolean {
  const unit = singleUnitView(group);
  if (!unit || unit.stepId !== scope.stepId) return true;
  return (
    unit.unitId === scope.unitId &&
    unit.planRevision === scope.planRevision &&
    unit.unitRevision === scope.unitRevision &&
    unit.inputRev === scope.inputRev
  );
}
