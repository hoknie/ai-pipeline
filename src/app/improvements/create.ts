import type { Database } from '../../platform/sqlite/index.ts';
import {
  createImprovementsServices,
  PolicyBudgetService,
} from '../../feature/improvements/services/index.ts';
import type {
  ImprovementCommand,
  PolicyBudgetRequest,
} from '../../feature/improvements/types/index.ts';
import type { ConfigService } from '../../feature/swarm-config/services/index.ts';
import type { ImprovementAvailability } from '../../feature/swarm-config/types/index.ts';

/** Connect policy through a port; improvement execution is deliberately not scheduled here. */
export function createImprovements(
  database: Database,
  config: ConfigService,
  now: () => number,
  availability: (repository: string) => ImprovementAvailability,
  refreshAvailability: (repository: string) => Promise<ImprovementAvailability>,
) {
  const services = createImprovementsServices({
    database,
    now,
    policy: {
      resolve: ({ repository, pipeline }) => {
        const policy = config.resolveImprovementPolicy(
          repository,
          pipeline,
          availability(repository),
        );
        return {
          mode: policy.mode,
          revision: policy.revision,
          ...(policy.unavailableReason === null
            ? {}
            : { unavailableReason: policy.unavailableReason }),
        };
      },
    },
  });
  const budget = new PolicyBudgetService(
    services.agentBudget,
    {
      resolve: (scope) => ({
        policy: config.resolveImprovementPolicy(
          scope.repository,
          scope.pipeline,
          availability(scope.repository),
        ),
        global: config.improvementSettings({ level: 'global' }).effective.limits,
      }),
    },
    now,
  );
  const raw = services.agentBudget;
  return {
    state: {
      list: services.state.list.bind(services.state),
      show: services.state.show.bind(services.state),
      metadata: services.state.metadata.bind(services.state),
      record: async (command: ImprovementCommand) => {
        const replay = services.state.replay(command);
        if (replay) return replay;
        // Control operations must remain possible even when discovery/configuration is broken.
        if (!['pause', 'wait', 'cancel', 'stale', 'fail'].includes(command.event.type))
          await refreshAvailability(command.repository);
        return services.state.record(command);
      },
    },
    agentBudget: {
      get: raw.get.bind(raw),
      usage: raw.usage.bind(raw),
      reservations: raw.reservations.bind(raw),
      finish: raw.finish.bind(raw),
    },
    reserveAgent: async (request: PolicyBudgetRequest) => {
      await refreshAvailability(request.repository);
      return budget.reserve(request);
    },
  };
}
