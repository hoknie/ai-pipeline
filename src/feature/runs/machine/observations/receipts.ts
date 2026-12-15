import type { VerificationReceiptV1 } from '../../types/verification/receipt.ts';
import { compareVerificationFingerprints } from '../../types/verification/fingerprint.ts';

export function currentReceipt(r: VerificationReceiptV1): boolean {
  return (
    (r.status === 'passed' || r.status === 'failed') &&
    !!r.completion?.after &&
    compareVerificationFingerprints(r.before, r.completion.after).status === 'fresh'
  );
}

/** A different check definition/test scope is not a state change of this failing check. */
export function comparableReceipt(a: VerificationReceiptV1, b: VerificationReceiptV1): boolean {
  return (
    currentReceipt(a) &&
    a.groupId === b.groupId &&
    a.stepId === b.stepId &&
    a.checkId === b.checkId &&
    a.unitId === b.unitId &&
    a.scope === b.scope &&
    a.revision === b.revision &&
    a.definition.source === b.definition.source &&
    a.definition.revision === b.definition.revision &&
    a.planRevision === b.planRevision &&
    a.unitRevision === b.unitRevision &&
    a.before.schemaVersion === b.before.schemaVersion &&
    a.before.keyVersion === b.before.keyVersion
  );
}
