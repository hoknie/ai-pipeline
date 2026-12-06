import { describe, expect, it, vi } from 'vitest';
import { improvementDecisionHandlers as handlers } from '../../../src/presentation/ipc/handlers/improvements/decisions.ts';
import type { IpcContext } from '../../../src/presentation/ipc/handlers/types.ts';
import type {
  DecisionPreview,
  DecisionReceipt,
} from '../../../src/feature/improvements/types/index.ts';

const command = {
  action: 'accept' as const,
  repository: '/repo',
  proposalId: 'p',
  expectedRevision: 1,
  previewDigest: 'original',
  requestId: 'request',
};
function setup() {
  const preview = {
    ...command,
    pipeline: 'allowed',
    step: 's',
    file: 'managed:allowed/s',
    sourceKind: 'managed',
    before: 'before-hash',
    after: 'after-hash',
    diff: 'allowed diff',
    evidence: [],
    comparisonRef: 'comparison',
    improvementId: 'i',
    tree: { private: 'secret' },
    config: { otherPipeline: 'secret' },
    beforeSnapshot: 'secret',
    afterSnapshot: 'secret',
    sourceVersions: { '/private/file': 'hash' },
  } as unknown as DecisionPreview;
  const receipt: DecisionReceipt = {
    ...command,
    id: 'receipt',
    actor: 'operator',
    at: 1,
    improvementId: 'i',
    preview,
    publication: { beforeSnapshot: 'secret', afterSnapshot: 'secret', diff: 'allowed diff' },
  };
  const service = {
    preview: vi.fn(async () => preview),
    history: vi.fn(async (): Promise<DecisionReceipt[]> => []),
    show: vi.fn(async () => receipt),
  };
  const can = vi.fn(() => true);
  const context = {
    actor: { kind: 'local' },
    services: {
      now: () => 1,
      improvements: { decisions: service },
      access: { can },
      improvementDecisionContexts: { read: () => ({ session: {} }) },
    },
  } as unknown as IpcContext;
  return { preview, receipt, service, can, context };
}

describe('decision transport boundaries', () => {
  it('projects rollback/reset rights against the receipt pipeline and project visibility', async () => {
    const box = setup();
    box.context.actor = { kind: 'user' } as IpcContext['actor'];
    box.service.history.mockResolvedValue([
      box.receipt,
      { ...box.receipt, id: 'rejected', action: 'reject' },
    ]);
    box.context.services.access.can = (_actor, action, resource) =>
      action !== 'config.write' || resource?.pipeline === undefined;
    const denied = await handlers.improvement_decision_history(command, box.context);
    expect(denied.map((r) => r.authorizedActions)).toEqual([
      { rollback: false, reset: false },
      { rollback: false, reset: false },
    ]);
    box.context.services.access.can = () => true;
    const allowed = await handlers.improvement_decision_history(command, box.context);
    expect(allowed.map((r) => r.authorizedActions)).toEqual([
      { rollback: true, reset: false },
      { rollback: false, reset: true },
    ]);
    box.context.services.access.can = (_actor, action) => action !== 'project.read';
    expect(
      (await handlers.improvement_decision_history(command, box.context))[0]?.authorizedActions
        ?.rollback,
    ).toBe(false);
  });
  it('projects control permissions against the current repository after a move', async () => {
    const box = setup();
    box.context.actor = { kind: 'user' } as IpcContext['actor'];
    box.service.history.mockResolvedValue([box.receipt]);
    box.context.services.access.can = (_actor, _action, resource) =>
      resource?.repository === '/moved';
    const history = await handlers.improvement_decision_history(
      { ...command, repository: '/moved' },
      box.context,
    );
    expect(history[0]?.authorizedActions?.rollback).toBe(true);
    box.context.services.access.can = (_actor, _action, resource) =>
      resource?.repository !== '/moved';
    expect(
      (
        await handlers.improvement_decision_history(
          { ...command, repository: '/moved' },
          box.context,
        )
      )[0]?.authorizedActions?.rollback,
    ).toBe(false);
  });
  it('returns completed pending and direct-confirm receipts before stale preview or old native proof checks', async () => {
    const box = setup();
    const pending = await handlers.improvement_decision_request(command, box.context);
    if (!('confirmationId' in pending)) throw new Error('expected pending');
    box.service.history.mockResolvedValue([box.receipt]);
    box.service.preview.mockRejectedValue(new Error('terminal preview'));
    const completed = await handlers.improvement_decision_pending(
      { confirmationId: pending.confirmationId },
      box.context,
    );
    expect(completed.receipt?.id).toBe('receipt');
    expect(completed.staleReason).toBeUndefined();
    expect(
      await handlers.improvement_decision_confirm(
        {
          confirmationId: pending.confirmationId,
          localProof: {
            sessionId: 'old-native-session',
            expiresAt: 1000,
            signature: '0'.repeat(64),
          },
        },
        box.context,
      ),
    ).toMatchObject({ id: 'receipt' });
    expect(JSON.stringify(completed)).not.toContain('secret');
    box.can.mockReturnValue(false);
    await expect(
      handlers.improvement_decision_pending(
        { confirmationId: pending.confirmationId },
        box.context,
      ),
    ).rejects.toThrow('access denied');
  });
  it('allowlists preview, pending and history; private publication/config never leave the daemon', async () => {
    const box = setup();
    const preview = await handlers.improvement_decision_preview(command, box.context);
    const pending = await handlers.improvement_decision_request(command, box.context);
    if (!('confirmationId' in pending)) throw new Error('expected pending');
    const shown = await handlers.improvement_decision_pending(
      { confirmationId: pending.confirmationId },
      box.context,
    );
    box.service.history.mockResolvedValue([box.receipt]);
    const history = await handlers.improvement_decision_history(command, box.context);
    for (const value of [preview, shown, history]) {
      expect(JSON.stringify(value)).not.toContain('secret');
      expect(JSON.stringify(value)).not.toContain('sourceVersions');
      expect(JSON.stringify(value)).not.toContain('Snapshot');
    }
    expect(history[0]?.publication).toEqual({ diff: 'allowed diff' });
  });
  it('returns exact durable replay before terminal preview checks without new presence', async () => {
    const box = setup();
    box.service.history.mockResolvedValue([box.receipt]);
    box.service.preview.mockRejectedValue(new Error('terminal preview is unavailable'));
    expect(await handlers.improvement_decision_request(command, box.context)).toMatchObject({
      id: 'receipt',
    });
    expect(box.service.preview).not.toHaveBeenCalled();
    box.can.mockReturnValue(false);
    await expect(handlers.improvement_decision_request(command, box.context)).rejects.toThrow(
      'access denied',
    );
  });
  it('replays exact consent with an alternate request ID, but prioritizes a conflicting existing ID', async () => {
    const box = setup();
    box.service.history.mockResolvedValue([box.receipt]);
    expect(
      await handlers.improvement_decision_request(
        { ...command, requestId: 'double-click' },
        box.context,
      ),
    ).toMatchObject({ id: 'receipt' });
    expect(box.service.preview).not.toHaveBeenCalled();
    box.service.history.mockResolvedValue([
      box.receipt,
      {
        ...box.receipt,
        id: 'rollback',
        action: 'rollback',
        decisionId: 'receipt',
        requestId: 'double-click',
      },
    ]);
    await expect(
      handlers.improvement_decision_request({ ...command, requestId: 'double-click' }, box.context),
    ).rejects.toThrow('Request ID belongs');
  });
  it('checks globally registered request IDs before falling back to an exact-consent replay', async () => {
    const box = setup();
    box.service.history.mockResolvedValue([box.receipt]);
    box.context.services.improvementDecisionContexts.confirmations = {
      requestFingerprint: () => 'another proposal fingerprint',
    } as never;
    await expect(
      handlers.improvement_decision_request(
        { ...command, requestId: 'already-used-elsewhere' },
        box.context,
      ),
    ).rejects.toThrow('Request ID belongs');
  });
  it.each([{ previewDigest: 'foreign' }, { action: 'reject' as const }])(
    'never replays a different consent under an alternate ID %j',
    async (change) => {
      const box = setup();
      box.service.history.mockResolvedValue([box.receipt]);
      await expect(
        handlers.improvement_decision_request(
          { ...command, ...change, requestId: 'alternate' },
          box.context,
        ),
      ).rejects.toThrow('different decision');
    },
  );
  it.each([
    { previewDigest: 'changed' },
    { expectedRevision: 2 },
    { action: 'reject' as const },
    { action: 'reject' as const, reason: 'different' },
  ])('rejects request-id reuse with a changed binding %j', async (change) => {
    const box = setup();
    box.service.history.mockResolvedValue([box.receipt]);
    await expect(
      handlers.improvement_decision_request({ ...command, ...change }, box.context),
    ).rejects.toThrow('different decision');
  });
  it('keeps the original pending binding and explicitly blocks stale accept', async () => {
    const box = setup();
    const pending = await handlers.improvement_decision_request(command, box.context);
    if (!('confirmationId' in pending)) throw new Error('expected pending');
    box.service.preview.mockResolvedValue({
      ...box.preview,
      previewDigest: 'new',
      expectedRevision: 2,
    });
    const shown = await handlers.improvement_decision_pending(
      { confirmationId: pending.confirmationId },
      box.context,
    );
    expect(shown.preview.previewDigest).toBe('original');
    expect(shown.preview.expectedRevision).toBe(1);
    expect(shown.staleReason).toContain('accept is blocked');
    await expect(handlers.improvement_decision_request(command, box.context)).rejects.toThrow(
      'stale',
    );
  });
  it('does not treat an unverified fallback as a fresh accept preview', async () => {
    const box = setup();
    box.service.preview.mockResolvedValue({
      ...box.preview,
      rejectionOnly: true,
      staleReason: 'sources changed',
    });
    await expect(handlers.improvement_decision_request(command, box.context)).rejects.toThrow(
      'sources changed',
    );
  });
});
