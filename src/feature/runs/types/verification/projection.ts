import type { Attempt } from '../attempt.ts';
import {
  sameVerificationScope,
  type VerificationReceiptV1,
  type VerificationStatus,
  type VerificationScope,
} from './receipt.ts';
import type { VerificationLogScope } from './logs.ts';

export interface VerificationCheckProjection {
  receiptId: string;
  command: string;
  result: VerificationStatus;
  evidence: string;
  /** Protected read parameters; authorization is re-evaluated on every request. */
  log: { logRef: string; scope: VerificationLogScope };
  /** A history read is not a trusted consumption barrier or a log integrity check. */
  freshness: 'unknown';
}

/** Reader-only historical projection. Never changes refs or claims current applicability. */
export function historicalVerificationChecks(
  runId: string,
  groupId: string,
  attempt: Attempt,
  receipts: readonly VerificationReceiptV1[],
  accepted?: VerificationScope,
): VerificationCheckProjection[] | undefined {
  const policy = attempt.input.review?.verification;
  if (!policy) return undefined;
  return (attempt.report?.implementation?.checks ?? []).flatMap((check) => {
    if (!check.receiptId) return [];
    const matches = receipts.filter(
      (receipt) =>
        receipt.id === check.receiptId &&
        receipt.v === 1 &&
        receipt.runId === runId &&
        receipt.groupId === groupId &&
        receipt.stepId === attempt.stepId &&
        receipt.attemptSeq === attempt.seq &&
        receipt.revision === policy.revision &&
        (accepted?.planRevision === undefined || sameVerificationScope(receipt, accepted)) &&
        receipt.scope === 'final',
    );
    if (matches.length !== 1) return [];
    const receipt = matches[0]!;
    const definitions = policy.checks.filter(
      (definition) =>
        definition.id === receipt.checkId &&
        definition.source === receipt.definition.source &&
        definition.revision === receipt.definition.revision &&
        JSON.stringify(definition.argv) === JSON.stringify(receipt.argv) &&
        definition.cwd === receipt.cwd,
    );
    if (definitions.length !== 1) return [];
    return [
      {
        receiptId: receipt.id,
        command: definitions[0]!.command,
        result: receipt.status,
        log: {
          logRef: receipt.logRef,
          scope: {
            runId: receipt.runId,
            groupId: receipt.groupId,
            stepId: receipt.stepId,
            unitId: receipt.unitId,
            attemptSeq: receipt.attemptSeq,
            generation: receipt.generation,
            invocationId: receipt.provenance.invocationId,
          },
        },
        evidence: `Historical receipt ${receipt.id}; log ${receipt.completion?.logRef ?? 'unavailable'}. Current inputs and log integrity have not been checked.`,
        freshness: 'unknown' as const,
      },
    ];
  });
}
