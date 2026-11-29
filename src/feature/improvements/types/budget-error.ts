import { AppError } from '../../../platform/errors/index.ts';

export interface AgentBudgetErrorDetails {
  scope: 'global' | 'project' | 'attempt';
  dimension: 'cost' | 'tokens' | 'slots' | 'attempts' | 'timeout';
  limit: number;
  used: number;
  requested: number;
  unknown?: boolean;
}

/** Domain details survive in-process handling without parsing the display message. */
export class AgentBudgetError extends AppError {
  readonly details: AgentBudgetErrorDetails;
  constructor(code: string, message: string, details: AgentBudgetErrorDetails) {
    super('invalid', message, { code });
    this.details = details;
  }
}
