import type { ImprovementBudget, ImprovementPolicy } from '../../swarm-config/types/index.ts';

/** Resolve the exact project/pipeline and retain independent global, not merged, caps. */
export interface PolicyBudgetPort {
  resolve(scope: { level: 'project'; repository: string; pipeline: string }): {
    policy: ImprovementPolicy;
    global: { analysis: ImprovementBudget; generation: ImprovementBudget };
  };
}
