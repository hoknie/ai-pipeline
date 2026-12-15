import type { Event } from '../../../machine/index.ts';
import { findGroup, sameUnitScope, singleUnitScope, type RunState } from '../../../types/index.ts';

/** Physical proof may consume a saved CLI exit, never another admission's report. */
export function verificationReportEvent(state: RunState, event: Event): Event | undefined {
  if (event.kind !== 'unit_writer_exited') return event;
  const { scope } = event;
  const group = findGroup(state, scope.groupId);
  const attempt = group?.attempts.at(-1);
  const owner = group?.singleUnit?.admissions.at(-1);
  const expected = group && attempt ? singleUnitScope(state, group, attempt) : undefined;
  if (
    !group ||
    !attempt ||
    !owner ||
    !expected ||
    !sameUnitScope(expected, scope) ||
    owner.attemptSeq !== attempt.seq ||
    owner.admissionId !== scope.admissionId ||
    owner.exited ||
    !owner.spawned ||
    !owner.pendingExit ||
    attempt.status !== 'running' ||
    group.status !== 'running' ||
    !Number.isSafeInteger(event.elapsedMs) ||
    event.elapsedMs < 0
  )
    return undefined;
  return {
    kind: 'attempt_exited',
    group: group.slug,
    seq: attempt.seq,
    exit: {
      ...owner.pendingExit,
      outsideChanges: event.outside?.outsideChanges ?? [],
      outsideChangesUnknown: event.outside?.outsideChangesUnknown ?? true,
      writerTreeExited: true,
    },
  };
}
