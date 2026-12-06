import {
  readContinuationFacts,
  type RunsServices,
  type RunsDependencies,
  type VerificationInputsProvider,
} from '../../feature/runs/services/index.ts';
import type { VerificationLogsPort } from '../../feature/runs/ports/index.ts';
import type { ApplicationOptions } from '../application.ts';

export function continuationReadPort(
  runs: () => RunsServices,
  options: Pick<ApplicationOptions, 'verificationInputs' | 'verificationExecution'>,
  defaults: VerificationInputsProvider,
  logs: VerificationLogsPort,
): Pick<RunsDependencies, 'continuationFacts'> {
  return {
    continuationFacts: (state, group, attempt, worktree) =>
      readContinuationFacts(
        {
          inputs:
            options.verificationInputs ?? (options.verificationExecution ? undefined : defaults),
          logs,
          physicallyReady: (current, part, target) =>
            !runs().checks.hasActive(current.run.id, part.slug) &&
            !part.attempts.some((one) => one !== target && one.awaitingExit) &&
            !runs()
              .effects.agentRoots()
              .some((root) => root.run === current.run.id && root.group === part.slug),
        },
        state,
        group,
        attempt,
        worktree,
      ),
  };
}
