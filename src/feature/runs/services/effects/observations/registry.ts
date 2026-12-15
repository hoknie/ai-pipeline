import type { RunState } from '../../../types/index.ts';
import type { EffectDependencies } from '../context.ts';
import { startWithRegistryProject } from '../conversations.ts';
import { failedPreparation, observeAdmission } from './preparation.ts';

/** Registry I/O is preparation too, including a lookup abandoned before startNow. */
export function prepareWithRegistryProject(
  deps: EffectDependencies,
  state: RunState,
  group: string,
  seq: number,
  startNow: () => Promise<void>,
): Promise<void> {
  observeAdmission(deps, state, group, seq);
  return startWithRegistryProject(deps, state, group, seq, startNow, () =>
    failedPreparation(deps, state, { run: state.run.id, group, seq }),
  );
}
