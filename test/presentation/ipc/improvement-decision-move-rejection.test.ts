import { expect, it } from 'vitest';
import { improvementDecisionHandlers as handlers } from '../../../src/presentation/ipc/handlers/improvements/decisions.ts';
import type { IpcContext } from '../../../src/presentation/ipc/handlers/types.ts';
import { decisionsFixture } from '../../feature/improvements/decisions-fixture.ts';

it('opens a new rejection-only card after move and loss of the probe plan, without rebinding old consent', async () => {
  const f = decisionsFixture();
  try {
    const old = await f.input();
    f.services.repositoryMove.writeMove('/project', '/moved');
    f.database.exec('DELETE FROM improvement_probe_intents');
    const context = {
      actor: { kind: 'local' },
      services: {
        now: () => 100,
        access: { can: () => true },
        registry: { entry: () => null },
        config: { serverSettings: () => ({ enabled: false }) },
        improvementDecisionContexts: {
          read: () => f.context,
          confirmedLocal: () => f.context,
        },
        improvements: { decisions: f.decisions },
      },
    } as unknown as IpcContext;
    const shown = await handlers.improvement_decision_preview(
      { repository: '/moved', proposalId: old.proposalId },
      context,
    );
    expect(shown).toMatchObject({ repository: '/moved', rejectionOnly: true });
    expect(shown.previewDigest).not.toBe(old.previewDigest);
    const request = {
      action: 'reject' as const,
      repository: '/moved',
      proposalId: shown.proposalId,
      expectedRevision: shown.expectedRevision,
      previewDigest: shown.previewDigest,
      requestId: 'moved-reject',
    };
    await expect(
      handlers.improvement_decision_request(
        { ...request, previewDigest: old.previewDigest },
        context,
      ),
    ).rejects.toThrow();
    const pending = await handlers.improvement_decision_request(request, context);
    if (!('confirmationId' in pending)) throw new Error('Expected confirmation');
    expect(
      await handlers.improvement_decision_pending(
        { confirmationId: pending.confirmationId },
        context,
      ),
    ).toMatchObject({ request, preview: shown });
    const confirmation = {
      confirmationId: pending.confirmationId,
      localProof: { sessionId: 'browser', expiresAt: 1000, signature: 'proof' },
    };
    const receipt = await handlers.improvement_decision_confirm(confirmation, context);
    expect(receipt).toMatchObject({ action: 'reject', preview: shown });
    expect(await handlers.improvement_decision_confirm(confirmation, context)).toEqual(receipt);
    expect(await f.decisions.history(request, f.context)).toHaveLength(1);
    expect(f.decisions.active('/moved')).toEqual([]);
    expect(f.verify).not.toHaveBeenCalled();
  } finally {
    f.database.close();
  }
});
