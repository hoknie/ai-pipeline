import type { ProcessExit } from '../../../../agents/services/index.ts';
import type { Attempt, FailReason, Group, RunState } from '../../../types/index.ts';
import type { Event } from '../../../machine/events.ts';
import { implementationConversation } from './provenance.ts';

/** Legacy restoration refusal, or P.4's terminal event held behind its physical barrier. */
export function resumeRefusalEvent(
  state: RunState,
  group: Group,
  attempt: Attempt,
  exit: ProcessExit,
  network: string | null,
  outsideChanges: string[] | null,
): Event | null {
  if (network !== null || !preTaskResumeRefusal(attempt, exit)) return null;
  const implementation = implementationConversation({ state, group, attempt });
  const admission = group.singleUnit?.admissions.find((owner) => owner.attemptSeq === attempt.seq);
  if (!implementation)
    return outsideChanges?.length === 0
      ? { kind: 'conversation_refused', group: group.slug, seq: attempt.seq }
      : null;
  if (
    exit.outcome.taskStarted !== false ||
    exit.outcome.sessionStarted !== false ||
    admission?.observedSessionId ||
    admission?.sessionMismatch
  )
    return null;
  return {
    kind: 'attempt_exited',
    group: group.slug,
    seq: attempt.seq,
    exit: {
      resumeRefusedBeforeTask: true,
      writerTreeExited: exit.treeExited === true,
      writerElapsedMs: exit.writerElapsedMs,
      sessionId: attempt.resumeSession,
      usage: exit.outcome.usage,
      failure: null,
      outsideChanges: outsideChanges ?? [],
      outsideChangesUnknown: outsideChanges === null,
    },
  };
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
