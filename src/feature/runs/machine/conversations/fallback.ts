import { buildInput, findGroup } from '../../types/index.ts';
import type { Ctx } from '../events.ts';
import { refreshUnitPreparation } from '../unit/admission.ts';
import { continuationApplies } from '../unit/budget.ts';

/** The adapter could not prove restoration before sending a task; keep revision/seq, not history. */
export function conversationUnavailable(m: Ctx, slug: string, seq: number, reason?: string): void {
  const group = findGroup(m.state, slug);
  const attempt = group?.attempts.find((item) => item.seq === seq);
  if (!group || attempt?.status !== 'running' || !attempt.resumeSession) return;
  const implementation = continuationApplies(m.state, group, attempt.stepId);
  if (implementation && group.singleUnit?.admissions.some((a) => a.attemptSeq === seq && a.spawned))
    return;
  const original = attempt.input;
  if (implementation)
    group.warnings.push(`Full continuation: ${reason ?? 'history_missing_or_truncated'}`);
  attempt.generation = attempt.seq;
  attempt.resumeSession = null;
  attempt.sessionId = null;
  // Project full input only after updating the existing admission's generation; the
  // envelope cursor and worker header must address the same preserved assignment.
  refreshUnitPreparation(m.state, slug, seq);
  attempt.input = buildInput(
    m.state.run,
    { ...group, attempts: group.attempts.filter((a) => a.seq < seq) },
    {
      stepIndex: attempt.stepIndex,
      resume: false,
      feedback: original.feedback,
      humanAnswer: original.humanAnswer,
      message: original.message,
      reviewed: original.reviewed,
      ...(original.review?.role === 'recovery'
        ? { recoveryFor: original.review.reviewerStep }
        : {}),
    },
    undefined,
    {
      originalTask: m.state.split?.task ?? group.task,
      review: original.review,
      generation: attempt.generation,
    },
  );
  if (original.singleUnit) attempt.input.singleUnit = structuredClone(original.singleUnit);
  if (original.registryProject) attempt.input.registryProject = original.registryProject;
}

/** A spawned process consumed its attempt identity even when restoration failed before work. */
export function conversationRefused(m: Ctx, slug: string, seq: number): void {
  const group = findGroup(m.state, slug);
  const attempt = group?.attempts.at(-1);
  if (
    !group ||
    attempt?.seq !== seq ||
    attempt.status !== 'running' ||
    !attempt.resumeSession ||
    attempt.report ||
    attempt.reason
  )
    return;
  const input = attempt.input;
  if (continuationApplies(m.state, group, attempt.stepId) && group.singleUnit) {
    const owner = group.singleUnit.admissions.find((a) => a.attemptSeq === seq);
    if (!owner?.exited) return;
    if (attempt.outsideChangesUnknown !== false || attempt.outsideChanges.length) {
      attempt.status = 'failed';
      attempt.reason = {
        kind: 'spawn',
        message: 'Resume fallback requires a known clean final tree',
      };
      attempt.finishedAt = m.now;
      group.status = 'failed';
      group.pending = null;
      group.reason = attempt.reason.message;
      return;
    }
    if (group.singleUnit.resumeFallbackUsed) {
      attempt.status = 'failed';
      attempt.reason = { kind: 'spawn', message: 'Resume fallback already used; no hidden replay' };
      attempt.finishedAt = m.now;
      group.status = 'failed';
      group.pending = null;
      group.reason = attempt.reason.message;
      return;
    }
    group.singleUnit.resumeFallbackUsed = true;
  }
  // This event is emitted only after the refusing CLI exited, not after a stop request.
  delete attempt.awaitingExit;
  attempt.status = 'failed';
  attempt.finishedAt = m.now;
  attempt.reason = { kind: 'spawn', message: 'The CLI refused to restore the exact conversation' };
  group.status = 'queued';
  group.pending = {
    stepIndex: attempt.stepIndex,
    resume: false,
    keepRuntime: true,
    feedback: input.feedback,
    humanAnswer: input.humanAnswer,
    message: input.message,
    reviewed: input.reviewed,
    ...(input.review?.role === 'recovery' ? { recoveryFor: input.review.reviewerStep } : {}),
  };
}
