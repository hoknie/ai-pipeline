import type { VerificationLogsPort } from '../../ports/verification/logs.ts';
import type { WorkerCheckStatus } from '../../types/verification/worker.ts';
import { verificationReceiptFreshness } from '../../types/verification/freshness.ts';
import type { VerificationFingerprint } from '../../types/verification/fingerprint.ts';
import type { VerificationLogStream } from '../../types/verification/logs.ts';
import type { RunEffects } from '../effects/effects.ts';
import type { RunStates } from '../states.ts';
import type { RunEngine } from '../engine.ts';
import { collectVerificationInputs } from '../effects/verification-inputs/index.ts';
import { rejected } from '../../../../platform/errors/index.ts';
import { verificationLogScope, type VerificationInputsProvider } from './context.ts';
import { intactVerificationLog } from './integrity.ts';
import { workerCheckReceipt } from './worker-context.ts';
import { checkSummary } from './check-summary.ts';

export interface CheckReadDependencies {
  states: RunStates;
  effects: RunEffects;
  engine: RunEngine;
  logs?: VerificationLogsPort;
  inputs?: VerificationInputsProvider;
}

export async function readCheckStatus(
  deps: CheckReadDependencies,
  request: { token: string; receiptId: string },
): Promise<WorkerCheckStatus> {
  const { state, group, attempt, receipt } = workerCheckReceipt(
    deps.states,
    deps.effects,
    request.token,
    request.receiptId,
  );
  let current: VerificationFingerprint | undefined;
  let lease;
  try {
    if (receipt.completion) lease = await deps.inputs?.acquire(state, group, attempt);
    if (lease)
      current = await collectVerificationInputs({
        ...lease.options(receipt),
        argv: receipt.argv,
        cwd: receipt.cwd,
        checkCatalogRevision: receipt.revision,
        planRevision: receipt.inputRev,
      });
  } catch {
    /* Lack of a consumption barrier means unknown, never cached success. */
  } finally {
    await lease?.release();
  }
  const result: WorkerCheckStatus = {
    receiptId: receipt.id,
    status: receipt.status,
    freshness: verificationReceiptFreshness(receipt, current, []),
    exitCode: receipt.completion?.exitCode ?? null,
    signal: receipt.completion?.signal ?? null,
    losses: [],
    summary: '',
    outputAvailable: false,
  };
  if (deps.logs && receipt.completion) {
    try {
      const subject = `worker:${request.token}`;
      const scope = verificationLogScope(receipt);
      const descriptor = await deps.logs.metadata(subject, scope, receipt.logRef);
      const intact = await intactVerificationLog(deps.logs, receipt);
      result.freshness = verificationReceiptFreshness(
        receipt,
        current,
        intact ? [receipt.logRef] : [],
      );
      result.losses = descriptor.losses;
      result.outputAvailable = true;
      result.summary = await checkSummary(deps.logs, subject, descriptor);
    } catch {
      result.outputAvailable = false;
      result.losses = ['integrity-unavailable'];
      result.freshness = verificationReceiptFreshness(receipt, current, []);
    }
  }
  workerCheckReceipt(deps.states, deps.effects, request.token, request.receiptId);
  return result;
}

export async function readCheckOutput(
  deps: CheckReadDependencies,
  request: {
    token: string;
    receiptId: string;
    stream: VerificationLogStream;
    offset: number;
    limit: number;
  },
) {
  const { receipt } = workerCheckReceipt(
    deps.states,
    deps.effects,
    request.token,
    request.receiptId,
  );
  if (!deps.logs) throw rejected('managed check output storage is unavailable');
  if (!receipt.completion)
    throw rejected('check output is not published yet; use status, not a rerun');
  const page = await deps.logs.page(
    `worker:${request.token}`,
    verificationLogScope(receipt),
    receipt.logRef,
    request.stream,
    request.offset,
    request.limit,
  );
  workerCheckReceipt(deps.states, deps.effects, request.token, request.receiptId);
  return page;
}
