import { isDeepStrictEqual } from 'node:util';
import { rejected } from '../../../../../platform/errors/index.ts';
import { findPipeline, groupPipeline } from '../../../../swarm-config/types/index.ts';
import type { ProbeExperiment, RunState } from '../../../types/index.ts';
import { applySkip } from '../../../types/skip.ts';

/** The exact durable member selects its side; titles and mutable variants cannot select it. */
export function verifyProbeSide(state: RunState, experiment: ProbeExperiment): void {
  const members = [...experiment.runs, ...(experiment.pendingRuns ?? [])].filter(
    (member) => member.runId === state.run.id,
  );
  const member = members[0];
  const config = member && experiment.configs?.[member.candidate];
  const pipeline = config && findPipeline(config, experiment.pipeline);
  if (members.length !== 1 || !config || !pipeline)
    throw rejected('the automatic probe has no exact pinned side');
  const present = new Set(groupPipeline(config, pipeline).steps.map((step) => step.id));
  const skipped = applySkip(
    config,
    experiment.pipeline,
    experiment.skip.filter((id) => present.has(id)),
  );
  const expected = { ...skipped, delivery: { ...skipped.delivery, auto: false } };
  if (
    state.run.variant !== member!.candidate ||
    state.run.repository !== experiment.repository ||
    state.run.pipeline !== experiment.pipeline ||
    state.run.skippedSteps.length !== 0 ||
    !isDeepStrictEqual(state.run.config, expected)
  )
    throw rejected('the queued automatic probe side changed');
}
