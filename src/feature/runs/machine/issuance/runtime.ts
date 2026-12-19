import type { Specialist } from '../../../swarm-config/types/index.ts';
import { attemptSeed, selectAttemptRuntime, type Group, type Run } from '../../types/index.ts';

/** One selector for issuance and prospective planner routes. */
export function plannedRuntime(
  run: Run,
  group: Pick<Group, 'slug' | 'attempts' | 'pending'>,
  specialist: Specialist,
  stepId: string,
  holds: Map<string, number>,
) {
  const stepIndex = group.pending?.stepIndex ?? 0;
  const seq = (group.attempts.at(-1)?.seq ?? 0) + 1;
  return selectAttemptRuntime({
    specialist,
    chains: run.config.chains,
    defaults: run.config.defaults,
    limitHolds: holds,
    attempts: group.attempts,
    stepIndex,
    round: group.attempts.filter((a) => a.stepIndex === stepIndex).length + 1,
    resume: (group.pending?.resume || group.pending?.managedResume) ?? false,
    managedResume: group.pending?.managedResume,
    keepRuntime: group.pending?.keepRuntime ?? false,
    provider: run.provider,
    seed: attemptSeed(run.id, group.slug, stepId, seq),
  });
}
