import type { AgentBudgetRequest } from './agent-budget.ts';

/** Production admission accepts an intent, never caller-selected ceilings or time. */
export type PolicyBudgetRequest = Omit<AgentBudgetRequest, 'limits' | 'now' | 'timeoutMs'> & {
  pipeline: string;
  policyRevision: string;
};
