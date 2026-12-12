import type { VerificationLogsPort } from '../../ports/verification/logs.ts';
import type { WorkerCheckStatus } from '../../types/verification/worker.ts';
import type { VerificationFingerprint } from '../../types/verification/fingerprint.ts';
import type { VerificationLogStream } from '../../types/verification/logs.ts';
import type { RunEffects } from '../effects/effects.ts';
import type { RunStates } from '../states.ts';
import type { RunEngine } from '../engine.ts';
import { collectVerificationInputs } from '../effects/verification-inputs/index.ts';
import { rejected } from '../../../../platform/errors/index.ts';
import { verificationLogScope, type VerificationInputsProvider } from './context.ts';
import { workerCheckReceipt } from './worker-context.ts';
import { readContinuationReceipt } from './continuation/receipt.ts';
import { intactVerificationLog, verificationLogDigest } from './integrity.ts';
import {
  verificationInputRevisions,
  verificationUnitIsCurrent,
} from '../../types/verification/scope/current.ts';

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
  const { state, group, receipt } = workerCheckReceipt(
    deps.states,
    deps.effects,
    request.token,
    request.receiptId,
  );
  let current: VerificationFingerprint | undefined;
  let lease;
  try {
    const owner = group.attempts.find(
      (one) => one.seq === receipt.attemptSeq && one.generation === receipt.generation,
    );
    if (receipt.completion && owner && verificationUnitIsCurrent(group, receipt))
      lease = await deps.inputs?.acquire(state, group, owner);
    if (lease)
      current = await collectVerificationInputs({
        ...lease.options(receipt),
        argv: receipt.argv,
        cwd: receipt.cwd,
        ...verificationInputRevisions(receipt),
      });
  } catch {
    /* Lack of a consumption barrier means unknown, never cached success. */
  } finally {
    await lease?.release();
  }
  const facts = await readContinuationReceipt(
    receipt,
    current,
    deps.logs,
    `worker:${request.token}`,
  );
  const result: WorkerCheckStatus = {
    receiptId: receipt.id,
    status: facts.outcome,
    freshness: facts.freshness,
    exitCode: facts.exitCode,
    signal: facts.signal,
    losses: facts.losses,
    summary: facts.summary,
    outputAvailable: facts.outputAvailable,
  };
  if (!verificationUnitIsCurrent(group, receipt))
    result.freshness = { status: 'stale', reasons: ['accepted-unit-changed'] };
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
  const descriptor = await deps.logs.metadata(
    `worker:${request.token}`,
    verificationLogScope(receipt),
    receipt.logRef,
  );
  if (
    verificationLogDigest(descriptor) !== receipt.completion.logDigest ||
    !(await intactVerificationLog(deps.logs, receipt))
  )
    throw rejected('managed check output integrity is unavailable');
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
