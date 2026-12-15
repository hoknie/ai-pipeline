import type { Attempt, RunState } from '../../../types/index.ts';
import type { EffectDependencies, AttemptKey } from '../context.ts';
import { failedPreparation } from '../observations/launch.ts';

export async function failBeforeSpawn(
  deps: EffectDependencies,
  state: RunState,
  key: AttemptKey,
  failure: NonNullable<Attempt['reason']>,
): Promise<void> {
  failedPreparation(deps, state, key);
  await deps.context.apply(state, {
    kind: 'attempt_exited',
    group: key.group,
    seq: key.seq,
    exit: {
      ...(state.run.singleUnit || state.run.unitPlan ? { writerTreeExited: true } : {}),
      sessionId: null,
      usage: null,
      failure,
      outsideChanges: [],
    },
  });
}
