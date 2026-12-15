import type { SupervisedProcess } from '../../../../agents/services/index.ts';
import { isServiceGroup, singleUnitScope, type UnitScope } from '../../../types/index.ts';
import type { EffectDependencies, Prepared } from '../context.ts';
import type { AttemptParts } from '../attempts.ts';
import { finishWriterOutside } from '../conversations/outcome.ts';
import { conversationFolder } from '../conversations.ts';
import { checkpointHistory } from '../conversations/history.ts';
import { verifyWorkspaceIdentity } from '../prepare/workspace-identity.ts';

/** The specialist timeout never extends the persisted admission deadline. */
export function writerTimeout(deps: EffectDependencies, prepared: Prepared): number {
  const { group, attempt, specialist } = prepared;
  const deadline = group.singleUnit?.admissions.find(
    (item) => item.attemptSeq === attempt.seq,
  )?.deadlineAt;
  return Math.min(
    specialist.timeoutSeconds * deps.timings.timeoutUnitMs,
    Math.max(0, (deadline ?? Infinity) - deps.now()),
  );
}

/** Invoked in serial immediately before launch: replayed effects cannot spawn twice. */
export async function claimWriter(deps: EffectDependencies, prepared: Prepared): Promise<boolean> {
  const { state, group, attempt } = prepared;
  const scope = singleUnitScope(state, group, attempt);
  if (!scope)
    return (
      isServiceGroup(group) ||
      (state.run.singleUnit?.stepId ?? state.run.unitPlan?.stepId) !== attempt.stepId
    );
  const owner = group.singleUnit?.admissions.at(-1);
  if (
    deps.context.stopping ||
    !owner ||
    owner.spawned ||
    owner.revoked ||
    owner.exited ||
    attempt.status !== 'running' ||
    attempt.reason !== null
  )
    return false;
  await verifyWorkspaceIdentity(state, group);
  if (deps.context.stopping) return false;
  const policy = state.run.implementationContinuation;
  if (policy && writerTimeout(deps, prepared) < policy.minAttemptMs) {
    await deps.context.apply(state, { kind: 'unit_prepare_expired', scope });
    return false;
  }
  await deps.context.apply(state, { kind: 'unit_spawn_claimed', scope });
  return true;
}

/** Confirmed cumulative intervals only: never manufacture a zero for an unknown exit. */
export function watchWriter(
  deps: EffectDependencies,
  prepared: Prepared,
  process: SupervisedProcess,
  _startedAt: number,
  parts?: Pick<AttemptParts, 'outside'>,
): void {
  const scope = singleUnitScope(prepared.state, prepared.group, prepared.attempt);
  if (!scope) return;
  let startedAt: number | undefined;
  let finalElapsed: number | undefined;
  let confirmedExit = false;
  let exitApplied = false;
  let savedElapsed: number | undefined;
  let observation = Promise.resolve();
  // A reservation, allocated PID or failed spawn is not proof of actual runtime.
  void (process.started ?? Promise.resolve(false)).then((started) => {
    if (started) startedAt = deps.now();
  });
  const elapsed = () =>
    startedAt === undefined ? 0 : Math.max(0, Math.floor(deps.now() - startedAt));
  const sample = () => {
    // A successful watermark needs no more writes while waiting for tree proof.
    // Serialize acknowledgements too: overlapping ticks must not save duplicates,
    // and a failed save must remain retryable with the same final watermark.
    observation = observation
      .catch(() => undefined)
      .then(async () => {
        if (startedAt === undefined || exitApplied) return;
        const isFinal = confirmedExit;
        const elapsedMs = finalElapsed ?? elapsed();
        if (!isFinal && savedElapsed === elapsedMs) return;
        await observeWriter(deps, prepared, scope, elapsedMs, isFinal, parts);
        savedElapsed = elapsedMs;
        if (isFinal) exitApplied = true;
      });
    return observation;
  };
  const timer = setInterval(() => {
    const owner = prepared.group.singleUnit?.admissions.find(
      (admission) => admission.attemptSeq === prepared.attempt.seq,
    );
    if (deps.context.stopping || owner?.exited || exitApplied) {
      clearInterval(timer);
      return;
    }
    void sample().catch(() => undefined);
  }, deps.timings.usageIntervalMs);
  timer.unref();
  void process.exited
    .then((exit) => {
      // Mutate synchronously before observeAttempt's later .then callback. The final
      // watermark travels in the exit event, not a separately fallible observation.
      exit.writerElapsedMs = exit.started === false ? 0 : (finalElapsed ?? elapsed());
      // CLI exit ends the last confirmed work interval. Unknown descendants keep the
      // physical fence, not a claim that idle wall-clock time is measured work.
      finalElapsed = exit.writerElapsedMs;
      return sample();
    })
    .catch(() => undefined);
  void process.treeExited
    ?.then(() => {
      finalElapsed ??= elapsed();
      confirmedExit = true;
      return sample();
    })
    .catch(() => undefined);
}

function observeWriter(
  deps: EffectDependencies,
  prepared: Prepared,
  scope: UnitScope,
  elapsedMs: number,
  exited: boolean,
  parts?: Pick<AttemptParts, 'outside'>,
): Promise<void> {
  return deps.context.serial(async () => {
    const { state, group, attempt, runtime } = prepared;
    if (!exited) return deps.context.apply(state, { kind: 'unit_elapsed', scope, elapsedMs });
    const folder = conversationFolder(state, group.slug, attempt);
    const session = attempt.sessionId ?? attempt.resumeSession;
    const owner = group.singleUnit?.admissions.find((a) => a.attemptSeq === attempt.seq);
    if (
      state.run.implementationContinuation &&
      folder &&
      session &&
      !owner?.sessionMismatch &&
      owner?.observedSessionId === session
    )
      checkpointHistory(runtime, folder, session, scope.attemptSeq);
    const outside = parts
      ? await finishWriterOutside(parts, state, {
          run: state.run.id,
          group: scope.groupId,
          seq: scope.attemptSeq,
        })
      : undefined;
    await deps.context.apply(state, { kind: 'unit_writer_exited', scope, elapsedMs, outside });
  });
}
