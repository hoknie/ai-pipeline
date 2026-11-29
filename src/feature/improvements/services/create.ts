import type { Database } from '../../../platform/sqlite/index.ts';
import type { ImprovementPolicyPort } from '../ports/index.ts';
import { ImprovementStateRepository } from '../repositories/index.ts';
import { AgentBudgetRepository } from '../repositories/agent-budget.ts';
import { AgentBudgetService } from './agent-budget.ts';
import { ImprovementStateService } from './state.ts';

export interface ImprovementsServices {
  state: ImprovementStateService;
  agentBudget: AgentBudgetService;
}
export function createImprovementsServices(dependencies: {
  database: Database;
  policy: ImprovementPolicyPort;
  now: () => number;
}): ImprovementsServices {
  return {
    agentBudget: new AgentBudgetService(
      dependencies.database,
      new AgentBudgetRepository(dependencies.database),
    ),
    state: new ImprovementStateService({
      repository: new ImprovementStateRepository(dependencies.database),
      policy: dependencies.policy,
      now: dependencies.now,
    }),
  };
}
