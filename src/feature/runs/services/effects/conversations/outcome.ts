import type { ProcessExit } from '../../../../agents/services/index.ts';
import {
  findGroup,
  type Attempt,
  type FailReason,
  type Group,
  type RunState,
} from '../../../types/index.ts';
import type { AttemptParts } from '../attempts.ts';
import type { AttemptKey, EffectDependencies } from '../context.ts';
import { purgeConversations } from '../conversations.ts';
import { keyOf } from '../context.ts';
import type { Event } from '../../../machine/events.ts';

// The observer retries the same ProcessExit after persistence failure. Never rebuild
// its terminal event from a now-consumed baseline or a changed attempt status.
const deliveries = new WeakMap<ProcessExit, { event: Event; purge: boolean; delivered: boolean }>();

type OutsideEvidence = { outsideChanges: string[]; outsideChangesUnknown: boolean };
const writerEvidence = new WeakMap<RunState, Map<string, OutsideEvidence>>();

/** Called in serial after physical proof, before releasing a pending CLI outcome. */
export async function finishWriterOutside(
  parts: Pick<AttemptParts, 'outside'>,
  state: RunState,
  key: AttemptKey,
): Promise<OutsideEvidence> {
  const group = findGroup(state, key.group);
  const pending = group?.singleUnit?.admissions.find(
    (item) => item.attemptSeq === key.seq,
  )?.pendingExit;
  const cache = writerEvidence.get(state) ?? new Map<string, OutsideEvidence>();
  const cached = cache.get(keyOf(key));
  if (cached) return cached;
  if (!pending) return { outsideChanges: [], outsideChangesUnknown: true };
  const changes = await parts.outside.finish(state, key);
  const evidence = { outsideChanges: changes ?? [], outsideChangesUnknown: changes === null };
  cache.set(keyOf(key), evidence);
  writerEvidence.set(state, cache);
  return evidence;
}

async function outsideAtExit(
  parts: AttemptParts,
  state: RunState,
  group: Group,
  key: AttemptKey,
  exit: ProcessExit,
): Promise<string[] | null> {
  const attempt = group.attempts.find((item) => item.seq === key.seq);
  const owner = group.singleUnit?.admissions.find((item) => item.attemptSeq === key.seq);
  if (attempt?.input.singleUnit && exit.treeExited !== true && !owner?.exited) return null;
  return parts.outside.finish(state, key);
}

function exitDelivery(
  dependencies: EffectDependencies,
  parts: AttemptParts,
  state: RunState,
  key: AttemptKey,
  exit: ProcessExit,
) {
  return async (event: Event, purge = true) => {
    // Physical proof can win the race with retry of the first CLI save. In that
    // case no pendingExit existed for the proof observer to finalize yet.
    const owner = findGroup(state, key.group)?.singleUnit?.admissions.find(
      (item) => item.attemptSeq === key.seq,
    );
    if (
      deliveries.has(exit) &&
      event.kind === 'attempt_exited' &&
      event.exit.writerTreeExited === false &&
      event.exit.outsideChangesUnknown &&
      owner?.exited
    ) {
      const outside = await parts.outside.finish(state, key);
      event.exit = {
        ...event.exit,
        writerTreeExited: true,
        outsideChanges: outside ?? [],
        outsideChangesUnknown: outside === null,
      };
    }
    const delivery = { event, purge, delivered: false };
    deliveries.set(exit, delivery);
    await dependencies.context.apply(state, event);
    delivery.delivered = true;
    if (purge) purgeConversations(state, key.group, key.seq);
  };
}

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
  const deliver = exitDelivery(dependencies, parts, state, key, exit);
  const cached = deliveries.get(exit);
  if (cached) return cached.delivered ? undefined : deliver(cached.event, cached.purge);
  const attempt = group.attempts.find((item) => item.seq === key.seq);
  if (!attempt) return;
  if (attempt.status !== 'running' || group.attempts.at(-1) !== attempt) {
    const outsideChanges = await outsideAtExit(parts, state, group, key, exit);
    const missingSession =
      state.run.cleanedAt === null &&
      group.attempts.at(-1) === attempt &&
      !attempt.sessionId &&
      exit.outcome.sessionId !== null;
    if (
      !attempt.input.singleUnit &&
      !attempt.awaitingExit &&
      (attempt.input.review || (!exit.outcome.usage && !missingSession))
    )
      return;
    // A timeout/skip can retire the attempt before the child really exits. Release the
    // physical-exit barrier (or fill legacy telemetry) through the machine, without
    // touching a newer attempt's tree.
    await deliver({
      kind: 'attempt_exited',
      group: key.group,
      seq: key.seq,
      exit: {
        ...(attempt.input.singleUnit
          ? { writerTreeExited: exit.treeExited === true, writerElapsedMs: exit.writerElapsedMs }
          : {}),
        sessionId: exit.outcome.sessionId,
        usage: exit.outcome.usage,
        failure: null,
        outsideChanges: outsideChanges ?? [],
        outsideChangesUnknown: outsideChanges === null,
      },
    });
    return;
  }
  await parts.actions.discardChanges(state, group);
  const outsideChanges = await outsideAtExit(parts, state, group, key, exit);
  if (network === null && outsideChanges?.length === 0 && preTaskResumeRefusal(attempt, exit)) {
    await deliver({ kind: 'conversation_refused', group: key.group, seq: key.seq }, false);
    return;
  }
  await deliver({
    kind: 'attempt_exited',
    group: key.group,
    seq: key.seq,
    exit: {
      ...(attempt.input.singleUnit
        ? { writerTreeExited: exit.treeExited === true, writerElapsedMs: exit.writerElapsedMs }
        : {}),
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
