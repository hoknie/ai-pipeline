import type {
  DecisionPreview,
  DecisionReceipt,
  ImprovementDecisionRequest,
  ImprovementDecisionPending,
  ImprovementDecisionConfirmation,
} from '../../../../../src/presentation/ipc/contract/index.ts';
import { call, json } from '../http.ts';

export interface ImprovementDecisionsApi {
  improvementDecisionPreview(repository: string, proposalId: string): Promise<DecisionPreview>;
  improvementDecisionHistory(repository: string, proposalId: string): Promise<DecisionReceipt[]>;
  improvementDecisionRequest(
    request: ImprovementDecisionRequest,
  ): Promise<ImprovementDecisionPending | DecisionReceipt>;
  improvementDecisionPending(confirmationId: string): Promise<ImprovementDecisionConfirmation>;
  improvementDecisionConfirm(confirmationId: string): Promise<DecisionReceipt>;
}

export function improvementDecisionsApi(): ImprovementDecisionsApi {
  const endpoint = '/api/improvements/decisions';
  return {
    improvementDecisionPreview: (repository, proposalId) =>
      call(`${endpoint}/preview`, json('POST', { repository, proposalId })),
    improvementDecisionHistory: (repository, proposalId) =>
      call(`${endpoint}/history`, json('POST', { repository, proposalId })),
    improvementDecisionRequest: (request) => call(`${endpoint}/request`, json('POST', request)),
    improvementDecisionPending: (confirmationId) =>
      call(`${endpoint}/pending?${new URLSearchParams({ confirmationId })}`),
    improvementDecisionConfirm: (confirmationId) =>
      call(`${endpoint}/confirm`, json('POST', { confirmationId })),
  };
}
