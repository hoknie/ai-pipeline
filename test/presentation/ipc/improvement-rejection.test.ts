import { expect, it } from 'vitest';
import { decisionsFixture } from '../../feature/improvements/decisions-fixture.ts';
import { improvementDecisionHandlers as handlers } from '../../../src/presentation/ipc/handlers/improvements/decisions.ts';
import type { IpcContext } from '../../../src/presentation/ipc/handlers/types.ts';

it('keeps public reject request/pending/confirm available for the shown binding after losing the probe plan', async () => {
  const fixture = decisionsFixture();
  try {
    const { outcome: _outcome, ...binding } = await fixture.input('public-reject');
    const context = {
      actor: { kind: 'local' },
      services: {
        now: () => 100,
        improvements: { decisions: fixture.decisions },
        access: { can: () => true },
        config: { serverSettings: () => ({ enabled: false }) },
        // Independent presence is tested with the real authorization adapter separately.
        improvementDecisionContexts: {
          read: () => fixture.context,
          confirmedLocal: () => fixture.context,
        },
      },
    } as unknown as IpcContext;
    const acceptPending = await handlers.improvement_decision_request(
      { ...binding, action: 'accept' },
      context,
    );
    if (!('confirmationId' in acceptPending)) throw new Error('expected pending accept');
    fixture.database.prepare('DELETE FROM improvement_probe_intents').run();
    const stale = await handlers.improvement_decision_pending(
      { confirmationId: acceptPending.confirmationId },
      context,
    );
    expect(stale.staleReason).toContain('improvements.evidence:');
    expect(stale.preview.previewDigest).toBe(binding.previewDigest);
    // Reopening the card must not require the client to have retained its old digest.
    const reopened = await handlers.improvement_decision_preview(
      { repository: binding.repository, proposalId: binding.proposalId },
      context,
    );
    expect(reopened).toMatchObject({
      previewDigest: binding.previewDigest,
      rejectionOnly: true,
      staleReason: 'improvements.evidence: Verified proposal evidence unavailable',
    });
    const rejected = await handlers.improvement_decision_request(
      { ...binding, action: 'reject' },
      context,
    );
    if (!('confirmationId' in rejected)) throw new Error('expected pending rejection');
    const pending = await handlers.improvement_decision_pending(
      { confirmationId: rejected.confirmationId },
      context,
    );
    expect(pending.request.action).toBe('reject');
    expect(pending.preview.previewDigest).toBe(binding.previewDigest);
    const receipt = await handlers.improvement_decision_confirm(
      {
        confirmationId: rejected.confirmationId,
        localProof: {
          sessionId: 'independent-presence',
          expiresAt: 1000,
          signature: 'a'.repeat(64),
        },
      },
      context,
    );
    expect(receipt.action).toBe('reject');
    expect(fixture.decisions.active(binding.repository)).toEqual([]);
    expect(fixture.confirm).toHaveBeenCalledOnce();
  } finally {
    fixture.database.close();
  }
});
