import type { Ctx, Event } from '../events.ts';
import { findGroup } from '../../types/index.ts';
import { accountUnitElapsed, reconcileUnitAdmissions } from './admission.ts';
import { attemptExited } from '../exits.ts';
export function writerExited(m: Ctx, e: Extract<Event, { kind: 'unit_writer_exited' }>): void {
  accountUnitElapsed(m.state, e.scope, e.elapsedMs);
  const group = findGroup(m.state, e.scope.groupId);
  const attempt = group?.attempts.find((item) => item.seq === e.scope.attemptSeq);
  if (attempt) delete attempt.awaitingExit;
  reconcileUnitAdmissions(m.state, {
    group: e.scope.groupId,
    seq: e.scope.attemptSeq,
    treeExited: true,
  });
  const pending = group?.singleUnit?.admissions.find(
    (item) => item.attemptSeq === e.scope.attemptSeq,
  )?.pendingExit;
  if (pending)
    attemptExited(m, e.scope.groupId, e.scope.attemptSeq, {
      ...pending,
      // Only a post-stop observation covers descendants' final writes. A
      // recovered/lost baseline cannot turn the CLI snapshot into proof.
      outsideChanges: e.outside?.outsideChanges ?? [],
      outsideChangesUnknown: e.outside?.outsideChangesUnknown ?? true,
      writerTreeExited: true,
    });
}
