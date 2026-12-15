import type { SupervisedProcess } from '../../../../agents/services/index.ts';
import type { AttemptParts } from '../attempts.ts';
import type { EffectDependencies, Prepared } from '../context.ts';
import { conversationFolder } from '../conversations.ts';
import { networkFailure } from '../runtime-check.ts';
import { checkpointHistory } from './history.ts';
import { finishAttempt } from './outcome.ts';
import { implementationConversation } from './provenance.ts';
import { trackExitObservation } from '../running.ts';

/** Retire physical resources before submitting the process outcome to the serial machine. */
export function observeAttempt(
  deps: EffectDependencies,
  parts: AttemptParts,
  prepared: Prepared,
  process: SupervisedProcess,
  timer: NodeJS.Timeout,
  release: () => void,
): void {
  const { state, group, key, runtime, attempt } = prepared;
  const observation = process.exited.then((exit) => {
    clearTimeout(timer);
    parts.usage.drop(key);
    parts.running.remove(key);
    if (process.pid !== undefined) deps.agentExit.agentGone({ pid: process.pid, ...key });
    release();
    const persist = (network: string | null) =>
      deps.context.serial(async () => {
        // Shutdown blocks scheduling, not facts. Persist the actual exit and its
        // final usage rather than turning a known exit into restart uncertainty.
        const folder = conversationFolder(state, group.slug, attempt);
        const session = exit.outcome.sessionId ?? attempt.sessionId ?? attempt.resumeSession;
        const owner = group.singleUnit?.admissions.find((a) => a.attemptSeq === attempt.seq);
        const implementation = implementationConversation(prepared);
        if (
          (attempt.input.review || implementation) &&
          (!implementation || (!owner?.sessionMismatch && owner?.observedSessionId === session)) &&
          (!attempt.input.singleUnit || exit.treeExited === true || owner?.exited) &&
          folder &&
          session &&
          !exit.outcome.conversationError
        )
          checkpointHistory(runtime, folder, session, key.seq);
        return finishAttempt(deps, parts, state, group, key, exit, network);
      });
    const deliver = () =>
      deps.context.stopping
        ? persist(null)
        : networkFailure(deps.network, state, key, exit).then(persist);
    let shutdownFailures = 0;
    const retry = (): Promise<void> =>
      deliver().catch(async (error: unknown) => {
        // Bound shutdown retries so a broken database rejects drain rather than
        // reporting success or hanging forever. Keep the original terminal fact.
        if (deps.context.stopping && ++shutdownFailures >= 3) throw error;
        // Retain the complete CLI outcome, not just tree proof, until its first save.
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, deps.timings.usageIntervalMs);
          if (!deps.context.stopping) timer.unref();
        });
        return retry();
      });
    return retry();
  });
  trackExitObservation(parts.running, observation);
}
