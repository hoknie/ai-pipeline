import { expect, it } from 'vitest';
import { decisionsFixture } from '../../feature/improvements/decisions-fixture.ts';
import { improvementDecisionHandlers as handlers } from '../../../src/presentation/ipc/handlers/improvements/decisions.ts';
import type { IpcContext } from '../../../src/presentation/ipc/handlers/types.ts';
import { researchView } from '../../../src/presentation/ipc/handlers/improvements/research.ts';

it.each([false, true])(
  'hides an unchecked stale diff (legacy stored preview: %s) and retains rejection',
  async (legacy) => {
    const fixture = decisionsFixture();
    try {
      const secret = 'PRIVATE_LEGACY_CANDIDATE_SNAPSHOT';
      if (legacy) {
        const saved = await fixture.decisions.preview(
          { repository: '/project', proposalId: 'proposal' },
          fixture.context,
        );
        fixture.database
          .prepare('UPDATE improvement_decision_previews SET preview_json = ?')
          .run(JSON.stringify({ ...saved, rejectionOnly: true, diff: secret }));
      }
      fixture.database.prepare('DELETE FROM improvement_probe_intents').run();
      const context = {
        actor: { kind: 'local' },
        services: {
          now: () => 100,
          improvements: { decisions: fixture.decisions },
          access: { can: () => true },
          config: { serverSettings: () => ({ enabled: false }) },
          improvementDecisionContexts: {
            read: () => fixture.context,
            confirmedLocal: () => fixture.context,
          },
        },
      } as unknown as IpcContext;
      const preview = await handlers.improvement_decision_preview(
        { repository: '/project', proposalId: 'proposal' },
        context,
      );
      expect(preview).toMatchObject({ rejectionOnly: true, diff: null });
      expect(JSON.stringify(preview)).not.toContain('beforeSnapshot');
      expect(JSON.stringify(preview)).not.toContain(secret);
      const internal = await fixture.decisions.preview(
        { repository: '/project', proposalId: 'proposal' },
        fixture.context,
      );
      expect(internal.diff).toBe('');
      const state = fixture.services.state.show({ repository: '/project', id: 'one' }).state;
      expect((await researchView(state, context)).diff).toBeNull();
      const pending = await handlers.improvement_decision_request(
        {
          action: 'reject',
          repository: preview.repository,
          proposalId: preview.proposalId,
          expectedRevision: preview.expectedRevision,
          previewDigest: preview.previewDigest,
          requestId: 'reject-unverified',
        },
        context,
      );
      if (!('confirmationId' in pending)) throw new Error('expected pending');
      const receipt = await handlers.improvement_decision_confirm(
        {
          confirmationId: pending.confirmationId,
          localProof: { sessionId: 'presence', expiresAt: 1000, signature: 'a'.repeat(64) },
        },
        context,
      );
      expect(receipt.action).toBe('reject');
      expect(receipt.preview.diff).toBeNull();
      expect(JSON.stringify(receipt)).not.toContain(secret);
      const history = await handlers.improvement_decision_history(
        { repository: '/project', proposalId: 'proposal' },
        context,
      );
      expect(history[0]?.preview.diff).toBeNull();
      expect(JSON.stringify(history)).not.toContain(secret);
    } finally {
      fixture.database.close();
    }
  },
);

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
