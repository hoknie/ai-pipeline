import { buildInput, findGroup } from '../../types/index.ts';
import type { Ctx } from '../events.ts';

/** The adapter could not prove restoration before sending a task; keep revision/seq, not history. */
export function conversationUnavailable(m: Ctx, slug: string, seq: number): void {
  const group = findGroup(m.state, slug);
  const attempt = group?.attempts.find((item) => item.seq === seq);
  if (!group || attempt?.status !== 'running' || !attempt.resumeSession) return;
  const original = attempt.input;
  attempt.generation = attempt.seq;
  attempt.resumeSession = null;
  attempt.sessionId = null;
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
