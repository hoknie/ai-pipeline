import type { VerificationLogsPort } from '../../../ports/verification/logs.ts';
import type { VerificationReceiptV1 } from '../../../types/verification/receipt.ts';
import type { VerificationFingerprint } from '../../../types/verification/fingerprint.ts';
import {
  verificationReceiptFreshness,
  type VerificationReceiptFreshness,
} from '../../../types/verification/freshness.ts';
import type { ContinuationCheckFact } from '../../../../agents/types/index.ts';
import { verificationLogScope } from '../context.ts';
import { intactVerificationLog, verificationLogDigest } from '../integrity.ts';
import { checkSummary } from '../check-summary.ts';

/** Same protected reads as worker status, also usable before a new worker token exists. */
export async function readContinuationReceipt(
  receipt: VerificationReceiptV1,
  current: VerificationFingerprint | undefined,
  logs: VerificationLogsPort | undefined,
  subject: string,
): Promise<ContinuationCheckFact & { freshness: VerificationReceiptFreshness }> {
  const { runId, groupId, stepId, unitId, attemptSeq, generation, revision, inputRev, scope } =
    receipt;
  const result: ContinuationCheckFact & { freshness: VerificationReceiptFreshness } = {
    receiptId: receipt.id,
    checkId: receipt.checkId,
    scope: {
      runId,
      groupId,
      stepId,
      unitId,
      attemptSeq,
      generation,
      revision,
      inputRev,
      scope,
      ...(receipt.planRevision === undefined ? {} : { planRevision: receipt.planRevision }),
      ...(receipt.unitRevision === undefined ? {} : { unitRevision: receipt.unitRevision }),
    },
    outcome: receipt.status,
    freshness: verificationReceiptFreshness(receipt, current, []),
    exitCode: receipt.completion?.exitCode ?? null,
    signal: receipt.completion?.signal ?? null,
    losses: [],
    summary: '',
    outputAvailable: false,
    logs: [],
  };
  if (!receipt.completion) return result;
  try {
    if (!logs) throw new Error('unavailable');
    const descriptor = await logs.metadata(subject, verificationLogScope(receipt), receipt.logRef);
    const intact = await intactVerificationLog(logs, receipt);
    if (!intact || verificationLogDigest(descriptor) !== receipt.completion.logDigest)
      throw new Error('unavailable');
    result.summary = await checkSummary(logs, subject, descriptor);
    result.outputAvailable = true;
    result.losses = descriptor.losses;
    result.freshness = verificationReceiptFreshness(
      receipt,
      current,
      intact ? [receipt.logRef] : [],
    );
    const streams = (['stdout', 'stderr'] as const).filter(
      (stream) => descriptor.streams[stream].storedBytes > 0,
    );
    const limit = streams.length === 2 ? 1000 : 2048;
    result.logs = streams.map((stream) => ({
      logRef: receipt.logRef,
      stream,
      offset: Math.max(0, descriptor.streams[stream].storedBytes - limit),
      endOffset: descriptor.streams[stream].storedBytes,
    }));
  } catch {
    result.losses = ['integrity-unavailable'];
  }
  return result;
}
