import { conflict } from '../../../../platform/errors/index.ts';
import { canonical } from '../../types/canonical.ts';
import type { DecisionReceipt } from '../../types/decisions.ts';
import type { DecisionDependencies } from './service.ts';

/** Called after BEGIN IMMEDIATE: closes cross-connection races after asynchronous consent. */
export function replayLocked(
  deps: DecisionDependencies,
  receipt: Pick<DecisionReceipt, 'requestId' | 'action' | 'proposalId'> & { repository?: string },
  fingerprint: string,
): DecisionReceipt | undefined {
  const request = deps.repository.request(receipt.requestId);
  if (request) {
    if (currentFingerprint(request.fingerprint, receipt.repository) !== fingerprint)
      throw conflict('improvements.request', 'Decision request conflict');
    return deps.repository.receipt(request.receipt_id)!;
  }
  const previous =
    receipt.action === 'accept' || receipt.action === 'reject'
      ? deps.repository.decided(receipt.proposalId)
      : deps.repository.action(receipt.proposalId, receipt.action);
  if (!previous) return undefined;
  const existing = canonical({
    action: previous.action,
    proposalId: previous.proposalId,
    repository: receipt.repository ?? previous.preview.repository,
    expectedRevision: previous.expectedRevision,
    previewDigest: previous.previewDigest,
    reason: previous.reason ?? null,
  });
  if (existing !== fingerprint)
    throw conflict('improvements.decision', 'Proposal already has a different decision');
  deps.repository.writeRequest(receipt.requestId, fingerprint, previous.id);
  return previous;
}

/** Audit keeps the original location; authority was checked against the current proposal scope. */
function currentFingerprint(fingerprint: string, repository?: string): string {
  if (!repository) return fingerprint;
  try {
    return canonical({ ...JSON.parse(fingerprint), repository });
  } catch {
    return fingerprint;
  }
}
