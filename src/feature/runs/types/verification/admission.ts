import { rejected } from '../../../../platform/errors/index.ts';
import { sameVerificationFacts } from './equality.ts';
import {
  sameVerificationScope,
  type VerificationReceiptV1,
  type VerificationScope,
} from './receipt.ts';
import type { VerificationFingerprint } from './fingerprint.ts';

/** Daemon limits, not worker arguments. Each attempt keeps its spent admissions on disk. */
// A valid catalog may require all 50 checks; the first pass must fit the budget.
export const CHECK_ADMISSION_LIMIT = 50;
export const CHECK_RERUN_REASON_LIMIT = 1000;
export const CHECK_TIMEOUT_MS = 600_000;
export interface CheckRerun {
  previousId: string;
  reason: string;
}

export function checkAdmissionKey(
  scope: VerificationScope,
  checkId: string,
  revision: string,
  before: VerificationFingerprint,
): string {
  return JSON.stringify([
    scope.runId,
    scope.groupId,
    scope.stepId,
    scope.unitId,
    scope.attemptSeq,
    scope.generation,
    scope.revision,
    scope.inputRev,
    ...(scope.planRevision === undefined ? [] : [scope.planRevision, scope.unitRevision]),
    scope.scope,
    checkId,
    revision,
    before,
  ]);
}

export function selectCheckAdmission(
  receipts: readonly VerificationReceiptV1[],
  scope: VerificationScope,
  key: string,
  rerun?: CheckRerun,
): VerificationReceiptV1 | undefined {
  const scoped = receipts.filter((r) => sameVerificationScope(r, scope) && r.managed);
  const matching = scoped.filter((r) => r.managed!.key === key);
  const latest = matching.at(-1);
  if (!rerun) return latest;
  if (!rerun.reason.trim() || rerun.reason.length > CHECK_RERUN_REASON_LIMIT)
    throw rejected('check rerun requires a bounded diagnostic reason');
  const successor = scoped.find((r) => r.managed?.rerun?.previousId === rerun.previousId);
  if (successor) {
    if (successor.managed!.key !== key || !sameVerificationFacts(successor.managed!.rerun, rerun))
      throw rejected('conflicting check rerun');
    return successor;
  }
  if (!latest || latest.id !== rerun.previousId || !latest.completion)
    throw rejected('check rerun requires the latest terminal receipt for these inputs');
  return undefined;
}
