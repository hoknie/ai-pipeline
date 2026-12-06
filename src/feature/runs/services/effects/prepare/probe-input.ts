import type { EffectDependencies, AttemptKey, Prepared } from '../context.ts';
import { waitingToSpawn } from '../conversations/before-spawn.ts';
import type { RunState } from '../../../types/index.ts';
import { ProbeIssuanceHold } from '../../probes/admitted/hold.ts';
import type { ProbeMaterializedInput } from '../../probes/admitted/materialized.ts';

/** The final check after asynchronous preparation, immediately before issuing the child. */
export async function readyToLaunch(
  dependencies: EffectDependencies,
  prepared: Prepared,
): Promise<boolean> {
  const { state, key, runtime, specialist, worktree } = prepared;
  if (
    !(await guardProbeInput(dependencies, state, key, {
      runtime: runtime.name,
      skills: specialist.skills,
      skillDirectories: runtime.skillDirectories(worktree, dependencies.config.home()),
      attachmentsDirectory: prepared.attachments,
    }))
  )
    return false;
  return waitingToSpawn(dependencies.context, state, key);
}

/** A deferred automatic probe must still reproduce its admitted input when it physically starts. */
export async function guardProbeInput(
  dependencies: EffectDependencies,
  state: RunState,
  key: AttemptKey,
  materialized?: ProbeMaterializedInput,
): Promise<boolean> {
  try {
    await dependencies.verifyProbeInput?.(state, materialized);
    return true;
  } catch (error) {
    if (error instanceof ProbeIssuanceHold) {
      await dependencies.context.apply(state, {
        kind: 'attempt_deferred',
        group: key.group,
        seq: key.seq,
      });
      return false;
    }
    await dependencies.context.apply(state, {
      kind: 'attempt_exited',
      group: key.group,
      seq: key.seq,
      exit: {
        sessionId: null,
        usage: null,
        outsideChanges: [],
        failure: {
          kind: 'spawn',
          message: error instanceof Error ? error.message : String(error),
          probeInput: true,
        },
      },
    });
    return false;
  }
}
