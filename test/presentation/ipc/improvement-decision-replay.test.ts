import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { createDecisionConfirmations } from '../../../src/feature/improvements/services/create.ts';
import { improvementDecisionHandlers as handlers } from '../../../src/presentation/ipc/handlers/improvements/decisions.ts';
import type { IpcContext } from '../../../src/presentation/ipc/handlers/types.ts';
import { decisionsFixture } from '../../feature/improvements/decisions-fixture.ts';

it('durably binds a successful alternate replay ID and refuses its reuse for another proposal', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aip-decision-replay-'));
  const file = join(directory, 'state.sqlite');
  let database = new Database(file);
  try {
    const fixture = decisionsFixture(database);
    const input = await fixture.input('original');
    const receipt = await fixture.decisions.decide(input, fixture.context);
    const request = { ...input, action: 'accept' as const, requestId: 'alternate' };
    const context = () =>
      ({
        actor: { kind: 'local' },
        services: {
          now: () => 100,
          access: { can: () => true },
          improvementDecisionContexts: {
            confirmations: createDecisionConfirmations(database),
            read: () => fixture.context,
          },
          improvements: {
            decisions: {
              history: vi.fn(async ({ proposalId }) =>
                proposalId === receipt.proposalId ? [receipt] : [],
              ),
              preview: vi.fn(async () => receipt.preview),
            },
          },
        },
      }) as unknown as IpcContext;
    expect(await handlers.improvement_decision_request(request, context())).toMatchObject({
      id: receipt.id,
      requestId: 'original',
    });
    for (const restart of [false, true]) {
      if (restart) {
        database.close();
        database = new Database(file);
      }
      await expect(
        handlers.improvement_decision_request(
          { ...request, proposalId: 'another-proposal' },
          context(),
        ),
      ).rejects.toThrow('Request ID belongs to a different decision');
      expect(await handlers.improvement_decision_request(request, context())).toMatchObject({
        id: receipt.id,
      });
    }
    const confirmations = createDecisionConfirmations(database);
    expect(() =>
      confirmations.bindRequest(
        'alternate',
        JSON.stringify({ repository: input.repository, proposalId: 'other' }),
        receipt.id,
      ),
    ).toThrow('Request ID belongs to a different decision');
    expect(confirmations.requestFingerprint('alternate')).not.toBe('different fingerprint');
    const moved = await handlers.improvement_decision_request(
      { ...request, repository: '/moved-repository' },
      context(),
    );
    expect(moved).toMatchObject({ id: receipt.id, preview: { repository: input.repository } });
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each([
  ['rollback', 'reject'],
  ['reset', 'accept'],
] as const)('refuses %s of %s before creating a confirmation', async (action, outcome) => {
  const fixture = decisionsFixture();
  try {
    const input = await fixture.input('original');
    const original = await fixture.decisions.decide(
      { ...input, outcome: outcome === 'accept' ? 'accepted' : 'rejected' },
      fixture.context,
    );
    const confirmations = createDecisionConfirmations(fixture.database);
    const save = vi.spyOn(confirmations, 'saveConfirmation');
    const context = {
      actor: { kind: 'local' },
      services: {
        now: () => 100,
        access: { can: () => true },
        improvementDecisionContexts: { confirmations, read: () => fixture.context },
        improvements: { decisions: fixture.decisions },
      },
    } as unknown as IpcContext;
    await expect(
      handlers.improvement_decision_request(
        {
          action,
          repository: input.repository,
          decisionId: original.id,
          expectedRevision: input.expectedRevision,
          previewDigest: input.previewDigest,
          requestId: 'invalid-control',
        },
        context,
      ),
    ).rejects.toThrow('Decision not available for this action');
    expect(save).not.toHaveBeenCalled();
    expect(confirmations.confirmationCount()).toBe(0);
    expect(fixture.confirm).toHaveBeenCalledOnce();
  } finally {
    fixture.database.close();
  }
});
