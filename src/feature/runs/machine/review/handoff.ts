import {
  describeFailReason,
  freshPending,
  isActionGroup,
  isSplitGroup,
  validateCycleReport,
  type Attempt,
  type Group,
  type Report,
} from '../../types/index.ts';
import type { AttemptExit, Ctx } from '../events.ts';
import { askHuman, commitEffect, failGroup, groupOf, restorePending } from '../steps.ts';

/** The saved exit is not a handoff until git acknowledges this exact attempt. */
export function stageHandoff(m: Ctx, group: Group, attempt: Attempt): boolean {
  const report = attempt.report;
  if (
    !attempt.input.review ||
    !report ||
    report.verdict === 'needs_human' ||
    report.handoff === 'accepted'
  )
    return false;
  const problem = validateCycleReport(group, attempt, report, m.verification);
  if (problem) {
    attempt.status = 'failed';
    attempt.reason = { kind: 'git', message: problem };
    failGroup(m, group, attempt.reason);
    return true;
  }
  report.handoff = 'committing';
  if (group.unitPlan && attempt.stepId === m.state.run.unitPlan?.stepId) {
    const unit = group.unitPlan.units[group.unitPlan.cursor];
    if (!unit || group.singleUnit?.admissions.some((a) => !a.exited)) {
      failGroup(m, group, { kind: 'git', message: 'unitPlan writer exit is unknown' });
      return true;
    }
    unit.status = 'checking';
  }
  m.effects.push({ ...commitEffect(m, group, attempt, report.summary), seq: attempt.seq });
  return true;
}

export function acceptHandoff(
  m: Ctx,
  slug: string,
  seq: number,
  apply: (m: Ctx, group: Group, attempt: Attempt) => void,
): void {
  const group = groupOf(m, slug);
  const attempt = group.attempts.at(-1);
  if (
    group.status !== 'running' ||
    attempt?.seq !== seq ||
    attempt.status !== 'finished' ||
    attempt.report?.handoff !== 'committing'
  )
    return;
  const problem = validateCycleReport(group, attempt, attempt.report, m.verification);
  if (problem) {
    failHandoff(group, seq, problem);
    failGroup(m, group, { kind: 'git', message: problem });
    return;
  }
  attempt.report.handoff = 'accepted';
  apply(m, group, attempt);
}

/** An outside-change answer releases the accepted handoff, not a new attempt. */
export function resumeVerdict(
  m: Ctx,
  group: Group,
  apply: (m: Ctx, group: Group, attempt: Attempt, report: Report) => void,
): void {
  const seq = group.pending?.deferredVerdict;
  if (seq === undefined) return;
  delete group.pending!.deferredVerdict;
  const attempt = group.attempts.find((item) => item.seq === seq);
  if (attempt?.status === 'finished' && attempt.report?.handoff === 'accepted')
    apply(m, group, attempt, attempt.report);
}

export function interruptHandoff(group: Group): boolean {
  const attempt = group.attempts.at(-1);
  if (group.status !== 'running' || attempt?.report?.handoff !== 'committing') return false;
  attempt.status = 'failed';
  attempt.reason = { kind: 'interrupted' };
  return true;
}

export function failHandoff(group: Group, seq: number, message: string): boolean {
  const attempt = group.attempts.at(-1);
  if (
    group.status !== 'running' ||
    attempt?.seq !== seq ||
    attempt.report?.handoff !== 'committing'
  )
    return false;
  attempt.status = 'failed';
  attempt.reason = { kind: 'git', message };
  delete attempt.report.handoff;
  return true;
}

/** Commit failure never exposes a managed candidate as a completed handoff. */
export function commitFailed(m: Ctx, slug: string, message: string, seq?: number): void {
  const group = groupOf(m, slug);
  if (seq !== undefined && !failHandoff(group, seq, message)) return;
  if (isSplitGroup(group)) {
    // The split's new groups cannot start without its committed result.
    m.state.groups = [];
    restorePending(group);
    group.status = 'failed';
    group.reason = describeFailReason({ kind: 'git', message });
    return;
  }
  if (!isActionGroup(group)) {
    failGroup(m, group, { kind: 'git', message });
    return;
  }
  group.status = 'failed';
  group.reason = describeFailReason({ kind: 'git', message });
  group.pending = freshPending(0);
}

export function askFromReport(group: Group, attempt: Attempt, report: Report): void {
  askHuman(
    group,
    attempt.stepIndex,
    report.feedback ?? '',
    report.questions ?? null,
    report.humanOnly ? 'request' : null,
  );
}

/** A late exit may fill telemetry, but never applies its report or starts another participant. */
export function lateUsage(group: Group, seq: number, exit: AttemptExit): void {
  const stopped = group.attempts.find((item) => item.seq === seq);
  if (!stopped || stopped.finishedAt === null) return;
  if (exit.usage !== null) stopped.usage = exit.usage;
  recordExitEvidence(stopped, exit);
  if (group.attempts.at(-1) === stopped) stopped.sessionId ??= exit.sessionId;
}

/** Telemetry stays honest even when a process exits after logical cancellation. */
export function recordExitEvidence(attempt: Attempt, exit: AttemptExit): void {
  attempt.denials = exit.denials ?? [];
  attempt.outsideChanges = [...exit.outsideChanges];
  attempt.outsideChangesUnknown = exit.outsideChangesUnknown ?? false;
}
