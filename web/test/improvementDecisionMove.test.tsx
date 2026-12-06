// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from './render.tsx';
import { DecisionPanel } from '../src/features/improvements/index.ts';
import type {
  DecisionPreview,
  DecisionReceipt,
  ImprovementDecisionRequest,
} from '../../src/presentation/ipc/contract/index.ts';
import type { ImprovementDecisionsApi } from '../src/shared/api/catalog/improvementDecisionsApi.ts';

afterEach(cleanup);

it.each([
  ['rollback', 'Roll back', 'accept', false],
  ['reset', 'Reset suppression', 'reject', false],
  ['rollback', 'Roll back', 'accept', true],
  ['reset', 'Reset suppression', 'reject', true],
] as const)(
  'uses the moved target for %s (%s, original %s, durable replay %s)',
  async (action, label, originalAction, replay) => {
    const preview: DecisionPreview = {
      repository: '/old',
      pipeline: 'feature',
      step: 'review',
      file: 'managed:project/feature',
      sourceKind: 'managed',
      before: 'a'.repeat(64),
      after: 'b'.repeat(64),
      diff: '-old\n+new',
      proposalId: 'p',
      improvementId: 'i',
      expectedRevision: 1,
      previewDigest: 'historical-digest',
      evidence: ['saved-evidence'],
      comparisonRef: 'saved-comparison',
    };
    const receipt: DecisionReceipt = {
      authorizedActions: {
        rollback: originalAction === 'accept',
        reset: originalAction === 'reject',
      },
      id: 'original',
      action: originalAction,
      actor: 'human',
      at: 1,
      requestId: 'original-request',
      proposalId: 'p',
      improvementId: 'i',
      expectedRevision: 1,
      previewDigest: 'historical-digest',
      preview,
    };
    const savedHistory = structuredClone([receipt]);
    const request: ImprovementDecisionRequest = {
      action,
      repository: '/moved',
      decisionId: receipt.id,
      expectedRevision: receipt.expectedRevision,
      previewDigest: receipt.previewDigest,
      requestId: 'control-request',
    };
    const client = {
      improvementDecisionPreview: vi.fn(async () => preview),
      improvementDecisionHistory: vi.fn(async () => [receipt]),
      improvementDecisionRequest: vi.fn(async () =>
        replay
          ? { ...receipt, id: 'control', action }
          : {
              status: 'confirmation_required' as const,
              confirmationId: 'c',
              confirmationPath: '/?improvementConfirmation=c',
              expiresAt: Date.now() + 1000,
              request,
            },
      ),
      improvementDecisionPending: vi.fn(async () => ({
        request,
        preview,
        expiresAt: Date.now() + 1000,
      })),
      improvementDecisionConfirm: vi.fn(async () => ({ ...receipt, id: 'control', action })),
    } satisfies ImprovementDecisionsApi;
    render(<DecisionPanel api={client} repository="/moved" proposalId="p" />);
    await screen.findByRole('button', { name: label });
    expect(screen.getByText('/old')).toBeDefined();
    expect(client.improvementDecisionPreview).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Reload preview / receipts' }));
    await waitFor(() => expect(client.improvementDecisionHistory).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: label }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    // Neither editable field can authorize actions on the previously loaded scope.
    for (const [index, value] of [
      [0, '/moved'],
      [1, 'p'],
    ] as const) {
      fireEvent.change(screen.getAllByRole('textbox')[index]!, { target: { value: 'other' } });
      expect(screen.queryByRole('button', { name: label })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Reload preview / receipts' })).toBeNull();
      fireEvent.change(screen.getAllByRole('textbox')[index]!, { target: { value } });
    }
    fireEvent.click(screen.getByRole('button', { name: label }));
    if (!replay) {
      const confirm = await screen.findByRole('button', { name: 'Confirm this operation' });
      fireEvent.click(confirm);
    }
    await screen.findByText(/Saved receipt: control/);
    expect(client.improvementDecisionRequest).toHaveBeenCalledExactlyOnceWith({
      ...request,
      requestId: expect.any(String),
    });
    if (replay) {
      expect(client.improvementDecisionPending).not.toHaveBeenCalled();
      expect(client.improvementDecisionConfirm).not.toHaveBeenCalled();
    } else {
      expect(client.improvementDecisionConfirm).toHaveBeenCalledExactlyOnceWith('c');
    }
    expect(client.improvementDecisionHistory.mock.calls).toEqual([
      ['/moved', 'p'],
      ['/moved', 'p'],
      ['/moved', 'p'],
    ]);
    expect([receipt]).toEqual(savedHistory);
  },
);
