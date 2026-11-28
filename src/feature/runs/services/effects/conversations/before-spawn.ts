import { findGroup, type RunState } from '../../../types/index.ts';
import type { AttemptKey, EffectDependencies } from '../context.ts';

/** In the serial queue, acknowledge a stopped lookup that can no longer spawn a process. */
export async function waitingToSpawn(
  context: EffectDependencies['context'],
  state: RunState,
  key: AttemptKey,
): Promise<boolean> {
  if (context.stopping) return false;
  const attempt = findGroup(state, key.group)?.attempts.find((item) => item.seq === key.seq);
  if (!attempt) return false;
  if (attempt.status === 'running' && attempt.reason === null) return true;
  if (attempt.awaitingExit || attempt.status === 'running') {
    await context.apply(state, {
      kind: 'attempt_exited',
      group: key.group,
      seq: key.seq,
      exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
    });
  }
  return false;
}

/** A pre-spawn failure also proves that no child exit will follow. */
export async function failBeforeSpawn(
  context: EffectDependencies['context'],
  state: RunState,
  group: string,
  seq: number,
  error: unknown,
): Promise<void> {
  await context.apply(state, {
    kind: 'attempt_exited',
    group,
    seq,
    exit: {
      sessionId: null,
      usage: null,
      outsideChanges: [],
      failure: { kind: 'spawn', message: (error as Error).message },
    },
  });
}
