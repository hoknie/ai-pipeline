import { AppError } from '../../../../platform/errors/index.ts';

export const OPERATOR_ACTIONS = ['pause', 'continue', 'cancel', 'rerun', 'strategy'] as const;
export type OperatorAction = (typeof OPERATOR_ACTIONS)[number];

export interface OperatorCommand {
  runId: string;
  group: string;
  step: string;
  action: OperatorAction;
  expectedRevision: number;
  key: string;
  previousReceipt?: string | undefined;
  reason?: string | undefined;
  parentRevision?: string | undefined;
}

/** The original committed outcome, not a refreshed view of the run. */
export interface OperatorAcknowledgment {
  runId: string;
  group: string;
  step: string;
  action: OperatorAction;
  revision: number;
  receiptId?: string;
}

export interface OperatorCommit {
  subject: string;
  key: string;
  fingerprint: string;
  expectedRevision: number;
  acknowledgment: OperatorAcknowledgment;
}
export function operatorConflict(
  code: 'operator.stale' | 'operator.key_conflict',
  message: string,
) {
  return new AppError('conflict', message, { code, responseCode: code });
}
