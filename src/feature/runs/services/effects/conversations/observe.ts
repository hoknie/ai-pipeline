import type { SupervisedProcess } from '../../../../agents/services/index.ts';
import type { AttemptParts } from '../attempts.ts';
import type { EffectDependencies, Prepared } from '../context.ts';
import { conversationFolder } from '../conversations.ts';
import { networkFailure } from '../runtime-check.ts';
import { checkpointHistory } from './history.ts';
import { finishAttempt } from './outcome.ts';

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
  void process.exited.then((exit) => {
    clearTimeout(timer);
    parts.usage.drop(key);
    parts.running.remove(key);
    if (process.pid !== undefined) deps.agentExit.agentGone({ pid: process.pid, ...key });
    release();
    if (deps.context.stopping) return undefined;
    const deliver = () =>
      networkFailure(deps.network, state, key, exit).then((network) =>
        deps.context.serial(async () => {
          if (deps.context.stopping) return;
          const folder = conversationFolder(state, group.slug, attempt);
          const session = exit.outcome.sessionId ?? attempt.resumeSession;
          if (attempt.input.review && folder && session && !exit.outcome.conversationError)
            checkpointHistory(runtime, folder, session, key.seq);
          return finishAttempt(deps, parts, state, group, key, exit, network);
        }),
      );
    const retry = (): Promise<void> =>
      deliver().catch(() => {
        if (deps.context.stopping) return;
        // Retain the complete CLI outcome, not just tree proof, until its first save.
        const timer = setTimeout(() => void retry(), deps.timings.usageIntervalMs);
        timer.unref();
      });
    return retry();
  });
}
