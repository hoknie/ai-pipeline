import type { ParamsOf } from '../../../../../src/presentation/ipc/contract/index.ts';
import type { OperatorAcknowledgment } from '../../../../../src/feature/runs/types/index.ts';
import type {
  ObservationsView,
  VerificationLogPage,
} from '../../../../../src/feature/runs/types/index.ts';
import { call, enc, post } from '../http.ts';

export type ManagedScope = { runId: string; group: string; step: string };
export type CheckOutput = ParamsOf<'run_check_output'>;
export type OperatorRequest = ParamsOf<'run_operator'>;

const path = ({ runId, group, step }: ManagedScope) =>
  `/api/runs/${enc(runId)}/groups/${enc(group)}/steps/${enc(step)}`;

export interface ManagedApi {
  runObservations(
    target: ManagedScope & { attempt?: number },
    signal?: AbortSignal,
  ): Promise<ObservationsView>;
  runCheckOutput(params: CheckOutput, signal?: AbortSignal): Promise<VerificationLogPage>;
  runOperator(params: OperatorRequest): Promise<OperatorAcknowledgment>;
}

export const managedApi: ManagedApi = {
  runObservations: (target, signal) =>
    call(
      `${path(target)}/observations${target.attempt === undefined ? '' : `?attempt=${target.attempt}`}`,
      signal ? { signal } : undefined,
    ),
  runCheckOutput: (params, signal) => {
    const { attempt, receiptId, stream, offset, limit } = params;
    const query = new URLSearchParams({
      attempt: String(attempt),
      receiptId,
      stream,
      offset: String(offset),
      limit: String(limit),
    });
    return call(`${path(params)}/artifacts/check-output?${query}`, signal ? { signal } : undefined);
  },
  runOperator: ({ runId, group, step, ...body }) =>
    post(`${path({ runId, group, step })}/operator`, body),
};
