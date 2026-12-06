import { rejected } from '../../../../../platform/errors/index.ts';
import type { ProbeStates, ProbeStore, RunState } from '../../../types/index.ts';
import { verifyProbeLaunchDependencies } from './dependencies.ts';
import { verifyMaterializedProbeInput, type ProbeMaterializedInput } from './materialized.ts';
import type { QueueAdvancePort } from '../../../ports/index.ts';
import { ProbeIssuanceHold } from './hold.ts';
import { verifyProbeSide } from './side.ts';

/** Physical issuance resolves ownership by exact durable member id, never source/title similarity. */
export async function verifyPhysicalProbeInput(
  state: RunState,
  store: ProbeStore,
  states: ProbeStates,
  dependencies: Parameters<typeof verifyProbeLaunchDependencies>[2] & { queue?: QueueAdvancePort },
  materialized?: ProbeMaterializedInput,
): Promise<void> {
  if (state.run.probeOf === null) return;
  const owners = store
    .list()
    .filter((experiment) =>
      [...experiment.runs, ...(experiment.pendingRuns ?? [])].some(
        (member) => member.runId === state.run.id,
      ),
    );
  if (owners.length > 1) throw rejected('the probe has more than one exact experiment owner');
  const experiment = owners[0];
  if (experiment?.automatic !== true) {
    if (state.run.origin === 'experiment')
      throw rejected('the automatic probe has no exact experiment owner');
    return;
  }
  const input = experiment.input;
  if (!input) throw rejected('the automatic probe is no longer issuable');
  if (
    state.run.probeOf !== experiment.sourceRun ||
    state.run.baseCommit !== experiment.baseCommit ||
    state.run.provider !== input.provider ||
    state.run.number !== input.number ||
    JSON.stringify(state.run.attachments) !== JSON.stringify(input.attachments)
  )
    throw rejected('the queued automatic probe input changed');
  const source = states.lookup(experiment.sourceRun);
  if (!source) throw rejected('the source of the queued automatic probe is gone');
  await verifyProbeLaunchDependencies(experiment, source, dependencies);
  verifyProbeSide(state, experiment);
  if (materialized) verifyMaterializedProbeInput(input, materialized);
  const hold =
    experiment.stopped !== null
      ? `the probe experiment is ${experiment.stopped}`
      : (dependencies.queue?.automaticProbeHold?.(
          experiment.repository,
          experiment.id,
          experiment.provider,
          state.run.id,
        ) ??
        (dependencies.queue?.automaticProbeHold ? null : 'automatic probe policy is unavailable'));
  if (hold !== null) {
    experiment.waiting = hold;
    store.save(experiment);
    throw new ProbeIssuanceHold(hold);
  }
}
