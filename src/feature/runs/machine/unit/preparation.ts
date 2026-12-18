import { findGroup, singleUnitScope, sameUnitScope, type UnitScope } from '../../types/index.ts';
import type { Ctx } from '../events.ts';
import { stopContinuation } from './budget.ts';
import { stopEscalation } from './escalation.ts';

/** Serialized no-spawn proof: a late preparation result cannot authorize a short attempt. */
export function expireUnitPreparation(m: Ctx, scope: UnitScope): void {
  const group = findGroup(m.state, scope.groupId);
  const attempt = group?.attempts.find((item) => item.seq === scope.attemptSeq);
  const owner = group?.singleUnit?.admissions.at(-1);
  const expected = group && attempt ? singleUnitScope(m.state, group, attempt) : undefined;
  if (
    !group ||
    !attempt ||
    !owner ||
    !expected ||
    !sameUnitScope(scope, expected) ||
    group.attempts.at(-1) !== attempt ||
    attempt.status !== 'running' ||
    attempt.reason !== null ||
    owner.attemptSeq !== scope.attemptSeq ||
    owner.admissionId !== scope.admissionId ||
    owner.generation !== scope.generation ||
    owner.spawned ||
    owner.revoked ||
    owner.exited ||
    !m.state.run.implementationContinuation
  )
    return;
  owner.revoked = true;
  owner.exited = true;
  owner.runtimeExited = true;
  attempt.status = 'failed';
  attempt.reason = { kind: 'timeout' };
  attempt.finishedAt = m.now;
  delete attempt.awaitingExit;
  if (owner.escalation) stopEscalation(group, attempt, 'attempt_timeout');
  else stopContinuation(group, 'attempt_timeout');
}
