import { AppError } from '../../../../../platform/errors/index.ts';

export interface ProbeBudgetDetails {
  scope:
    | 'root'
    | 'global_window'
    | 'project_window'
    | 'plan'
    | 'global_concurrency'
    | 'project_concurrency';
  limit: number;
  used: number;
  requested: number;
}

export class ProbeBudgetError extends AppError {
  readonly details: ProbeBudgetDetails;
  constructor(message: string, details: ProbeBudgetDetails) {
    super('invalid', message, { code: 'probe.budget' });
    this.details = details;
  }
}
