import type { ProcessExit } from '../../../../agents/services/index.ts';
import type { Attempt, FailReason, Group, RunState } from '../../../types/index.ts';
import type { AttemptParts } from '../attempts.ts';
import type { AttemptKey, EffectDependencies } from '../context.ts';
import { purgeConversations } from '../conversations.ts';

/** A stopped process no longer has authority; only a proved pre-task refusal may spawn afresh. */
export async function finishAttempt(
  dependencies: EffectDependencies,
  parts: AttemptParts,
  state: RunState,
  group: Group,
  key: AttemptKey,
  exit: ProcessExit,
  network: string | null,
): Promise<void> {
  const attempt = group.attempts.find((item) => item.seq === key.seq);
  if (!attempt) return;
  if (attempt.status !== 'running' || group.attempts.at(-1) !== attempt) {
    const outsideChanges = await parts.outside.finish(state, key);
    const missingSession =
      state.run.cleanedAt === null &&
      group.attempts.at(-1) === attempt &&
      !attempt.sessionId &&
      exit.outcome.sessionId !== null;
    if (!attempt.awaitingExit && (attempt.input.review || (!exit.outcome.usage && !missingSession)))
      return;
    // A timeout/skip can retire the attempt before the child really exits. Release the
    // physical-exit barrier (or fill legacy telemetry) through the machine, without
    // touching a newer attempt's tree.
    await dependencies.context.apply(state, {
      kind: 'attempt_exited',
      group: key.group,
      seq: key.seq,
      exit: {
        sessionId: exit.outcome.sessionId,
        usage: exit.outcome.usage,
        failure: null,
        outsideChanges: outsideChanges ?? [],
        outsideChangesUnknown: outsideChanges === null,
      },
    });
    purgeConversations(state, group.slug, key.seq);
    return;
  }
  await parts.actions.discardChanges(state, group);
  const outsideChanges = await parts.outside.finish(state, key);
  if (network === null && outsideChanges?.length === 0 && preTaskResumeRefusal(attempt, exit)) {
    await dependencies.context.apply(state, {
      kind: 'conversation_refused',
      group: key.group,
      seq: key.seq,
    });
    return;
  }
  await dependencies.context.apply(state, {
    kind: 'attempt_exited',
    group: key.group,
    seq: key.seq,
    exit: {
      sessionId:
        attempt?.resumeSession && conversationFailure(attempt, exit, network)
          ? attempt.resumeSession
          : exit.outcome.sessionId,
      usage: exit.outcome.usage,
      failure: conversationFailure(attempt, exit, network),
      outsideChanges: outsideChanges ?? [],
      outsideChangesUnknown: outsideChanges === null,
      denials: exit.outcome.denials,
      onLimit: dependencies.queue.onLimitOf(state.run.repository),
      reply: exit.outcome.reply ?? null,
    },
  });
  purgeConversations(state, group.slug, key.seq);
}

/** Only a refusal before session initialization can safely restart without replaying work. */
export function preTaskResumeRefusal(attempt: Attempt | undefined, exit: ProcessExit): boolean {
  if (
    !attempt?.resumeSession ||
    !attempt.input.review ||
    attempt.status !== 'running' ||
    attempt.reason !== null ||
    attempt.generation == null ||
    attempt.report ||
    exit.spawnError ||
    exit.signal !== null ||
    exit.code === null ||
    exit.code === 0 ||
    exit.outcome.sessionStarted ||
    exit.outcome.taskStarted ||
    (exit.outcome.conversationError && exit.outcome.sessionStarted !== false) ||
    exit.outcome.denials.length > 0 ||
    exit.outcome.usageLimit ||
    exit.outcome.networkError ||
    exit.outcome.reply?.trim() ||
    exit.outcome.sessionId !== null ||
    (exit.outcome.usage?.outputTokens ?? 0) > 0
  )
    return false;
  const error = exit.outcome.error ?? '';
  if (
    /\b(?:not authorized|unauthorized|forbidden|access denied|permission denied|authentication)\b/i.test(
      error,
    )
  )
    return false;
  return /\b(?:session|thread|conversation)\b[^\n]*(?:not found|does not exist|is missing)|\bno (?:session|thread|conversation)\b[^\n]*\bfound\b|\b(?:cannot|could not) find (?:the |a )?(?:session|thread|conversation)\b/i.test(
    error,
  );
}

/** A CLI must confirm the exact restored ID; a replacement conversation cannot submit a report. */
export function conversationFailure(
  attempt: Attempt | undefined,
  exit: ProcessExit,
  network: string | null,
): FailReason | null {
  const error = exit.spawnError ?? exit.outcome.conversationError;
  if (error) return { kind: 'spawn', message: error };
  if (exit.outcome.sessionId === null || exit.outcome.sessionId === attempt?.resumeSession) {
    if (exit.outcome.usageLimit)
      return { kind: 'usage_limit', resetsAt: exit.outcome.usageLimit.resetsAt };
    if (network !== null) return { kind: 'network', problem: network };
  }
  if (
    attempt?.generation != null &&
    attempt.resumeSession &&
    exit.outcome.sessionId !== attempt.resumeSession
  ) {
    return {
      kind: 'spawn',
      message: `resumed session ${exit.outcome.sessionId ?? '(missing)'} is not the stored conversation ${attempt.resumeSession}`,
    };
  }
  if (exit.outcome.usageLimit)
    return { kind: 'usage_limit', resetsAt: exit.outcome.usageLimit.resetsAt };
  return network !== null ? { kind: 'network', problem: network } : null;
}
