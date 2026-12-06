import type { ImprovementPolicyPort } from '../../feature/improvements/ports/index.ts';
import type { ConfigService } from '../../feature/swarm-config/services/index.ts';
import type { ImprovementAvailability } from '../../feature/swarm-config/types/index.ts';

export function statePolicy(
  config: ConfigService,
  availability: (repository: string) => ImprovementAvailability,
): ImprovementPolicyPort {
  return {
    resolve: ({ repository, pipeline }) => {
      const policy = config.resolveImprovementPolicy(
        repository,
        pipeline,
        availability(repository),
      );
      return {
        mode: policy.mode,
        revision: policy.revision,
        changes: policy.changes,
        ...(policy.unavailableReason === null
          ? {}
          : { unavailableReason: policy.unavailableReason }),
      };
    },
  };
}
