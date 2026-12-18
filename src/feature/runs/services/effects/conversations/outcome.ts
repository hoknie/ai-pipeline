import type { ProcessExit } from '../../../../agents/services/index.ts';
import { findGroup, type Attempt, type Group, type RunState } from '../../../types/index.ts';
import type { AttemptParts } from '../attempts.ts';
import type { AttemptKey, EffectDependencies } from '../context.ts';
import { purgeConversations } from '../conversations.ts';
import { keyOf } from '../context.ts';
import type { Event } from '../../../machine/events.ts';
import { conversationFailure, resumeRefusalEvent } from './resume.ts';
import { implementationConversation } from './provenance.ts';
export { preTaskResumeRefusal, conversationFailure } from './resume.ts';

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
    if (state.run.unitEscalation && owner && event.kind === 'attempt_exited') {
      // Legacy usage may fill absent counters with zero. Only complete adapter
      // evidence can authorize another paid writer under the escalation policy.
      event.exit = { ...event.exit, usage: exit.measuredUsage ?? null };
    }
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

async function observeExitSession(
  dependencies: EffectDependencies,
  state: RunState,
  group: Group,
  attempt: Attempt,
  key: AttemptKey,
  exit: ProcessExit,
): Promise<void> {
  if (!implementationConversation({ state, group, attempt }) || !exit.outcome.sessionId) return;
  const session = exit.outcome.sessionId;
  const owner = group.singleUnit?.admissions.find((item) => item.attemptSeq === key.seq);
  if (
    owner?.observedSessionId === session &&
    attempt.sessionId === session &&
    (!attempt.resumeSession || attempt.resumeSession === session)
  )
    return;
  // The terminal observation remains evidence after timeout, never reporting authority.
  await dependencies.context.apply(state, {
    kind: 'attempt_session',
    group: key.group,
    seq: key.seq,
    sessionId: exit.outcome.sessionId,
  });
}

function terminalIdentity(
  state: RunState,
  group: Group,
  attempt: Attempt,
  exit: ProcessExit,
  network: string | null,
) {
  const mismatch =
    implementationConversation({ state, group, attempt }) &&
    group.singleUnit?.admissions.find((owner) => owner.attemptSeq === attempt.seq)?.sessionMismatch;
  const failure = mismatch
    ? { kind: 'spawn' as const, message: 'The CLI reported conflicting conversation identities' }
    : conversationFailure(attempt, exit, network);
  const sessionId = mismatch
    ? (attempt.resumeSession ?? attempt.sessionId)
    : attempt.resumeSession && failure
      ? attempt.resumeSession
      : exit.outcome.sessionId;
  return { failure, sessionId };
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
  await observeExitSession(dependencies, state, group, attempt, key, exit);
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
  const refused = resumeRefusalEvent(state, group, attempt, exit, network, outsideChanges);
  if (refused) {
    await deliver(refused, false);
    return;
  }
  const identity = terminalIdentity(state, group, attempt, exit, network);
  await deliver({
    kind: 'attempt_exited',
    group: key.group,
    seq: key.seq,
    exit: {
      ...(attempt.input.singleUnit
        ? { writerTreeExited: exit.treeExited === true, writerElapsedMs: exit.writerElapsedMs }
        : {}),
      ...identity,
      usage: exit.outcome.usage,
      outsideChanges: outsideChanges ?? [],
      outsideChangesUnknown: outsideChanges === null,
      denials: exit.outcome.denials,
      onLimit: dependencies.queue.onLimitOf(state.run.repository),
      reply: exit.outcome.reply ?? null,
    },
  });
}
