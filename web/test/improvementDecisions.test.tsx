// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from './render.tsx';
import { DecisionPanel } from '../src/features/improvements/index.ts';
import { useDecision } from '../src/features/improvements/useDecision.ts';
import { useDecisionTarget } from '../src/features/improvements/useDecisionTarget.ts';
import type {
  DecisionPreview,
  DecisionReceipt,
} from '../../src/presentation/ipc/contract/index.ts';
import type { ImprovementDecisionsApi } from '../src/shared/api/catalog/improvementDecisionsApi.ts';
import { ApiError } from '../src/shared/api/http.ts';
afterEach(cleanup);

const preview: DecisionPreview = {
  repository: '/repo',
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
  previewDigest: 'digest',
  evidence: ['evidence:1'],
  comparisonRef: 'comparison:1',
};
const request = {
  action: 'accept' as const,
  repository: '/repo',
  proposalId: 'p',
  expectedRevision: 1,
  previewDigest: 'digest',
  requestId: 'request',
};
const receipt: DecisionReceipt = {
  authorizedActions: { rollback: true, reset: false },
  id: 'saved-receipt',
  action: 'accept',
  actor: 'human',
  at: 1,
  requestId: 'request',
  proposalId: 'p',
  improvementId: 'i',
  expectedRevision: 1,
  previewDigest: 'digest',
  preview,
};

function api() {
  return {
    improvementDecisionPreview: vi.fn(async () => preview),
    improvementDecisionHistory: vi.fn(async (): Promise<DecisionReceipt[]> => []),
    improvementDecisionRequest: vi.fn(async () => ({
      status: 'confirmation_required' as const,
      confirmationId: 'c',
      confirmationPath: '/?improvementConfirmation=c',
      expiresAt: Date.now() + 1000,
      request,
    })),
    improvementDecisionPending: vi.fn(async () => ({
      request,
      preview,
      expiresAt: Date.now() + 1000,
    })),
    improvementDecisionConfirm: vi.fn(async () => receipt),
  } satisfies ImprovementDecisionsApi;
}

describe('human decision card', () => {
  it.each([false, true])(
    'stops polling A after opening a failing confirmation B (late A response=%s)',
    async (lateResponse) => {
      const client = api();
      vi.useFakeTimers();
      try {
        let view!: ReturnType<typeof render>;
        await act(async () => {
          view = render(<DecisionPanel api={client} confirmationId="c" refreshKey={1} />);
        });
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Confirm this operation' }));
        });
        expect(screen.getByText(/Saved receipt: saved-receipt/)).toBeDefined();
        let finishHistory!: (value: DecisionReceipt[]) => void;
        if (lateResponse) {
          client.improvementDecisionHistory.mockImplementationOnce(
            () => new Promise((resolve) => (finishHistory = resolve)),
          );
          view.rerender(<DecisionPanel api={client} confirmationId="c" refreshKey={2} />);
        }
        const nextPreview = {
          ...preview,
          repository: '/other',
          proposalId: 'other',
          diff: 'B diff',
          evidence: ['B evidence'],
        };
        client.improvementDecisionPending.mockRejectedValueOnce(new ApiError(500, 'B unavailable'));
        client.improvementDecisionPending.mockResolvedValue({
          request: { ...request, repository: '/other', proposalId: 'other', requestId: 'B' },
          preview: nextPreview,
          expiresAt: Date.now() + 10000,
        });
        await act(async () => {
          view.rerender(<DecisionPanel api={client} confirmationId="B" refreshKey={2} />);
        });
        expect(screen.getByRole('alert').textContent).toBe('B unavailable');
        const historyReads = client.improvementDecisionHistory.mock.calls.length;
        const previewReads = client.improvementDecisionPreview.mock.calls.length;
        await act(async () => {
          if (lateResponse) finishHistory([receipt]);
          await vi.advanceTimersByTimeAsync(5000);
        });
        expect(client.improvementDecisionHistory).toHaveBeenCalledTimes(historyReads);
        expect(client.improvementDecisionPreview).toHaveBeenCalledTimes(previewReads);
        expect(screen.getByRole('alert').textContent).toBe('B unavailable');
        expect(screen.queryByText('evidence:1')).toBeNull();
        expect(screen.queryByText(/Saved receipt:/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Confirm this operation' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Roll back' })).toBeNull();
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Reload preview / receipts' }));
        });
        expect(client.improvementDecisionPending).toHaveBeenLastCalledWith('B');
        expect(client.improvementDecisionHistory).toHaveBeenLastCalledWith('/other', 'other');
        expect(screen.getByText('B diff')).toBeDefined();
        expect(screen.getByText('B evidence')).toBeDefined();
        expect(screen.queryByText('evidence:1')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.getByRole('button', { name: 'Confirm this operation' })).toHaveProperty(
          'disabled',
          false,
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('does not request preview A after a superseded live read returns empty history', async () => {
    const client = api();
    const nextPreview = {
      ...preview,
      repository: '/other',
      proposalId: 'other',
      diff: 'B diff',
      evidence: ['B evidence'],
    };
    vi.useFakeTimers();
    try {
      let view!: ReturnType<typeof render>;
      await act(async () => {
        view = render(<DecisionPanel api={client} repository="/repo" proposalId="p" />);
      });
      expect(screen.getByText('evidence:1')).toBeDefined();
      expect(screen.getByRole('button', { name: 'Accept' })).toBeDefined();
      expect(client.improvementDecisionPending).not.toHaveBeenCalled();
      expect(client.improvementDecisionConfirm).not.toHaveBeenCalled();
      let finishHistory!: (value: DecisionReceipt[]) => void;
      client.improvementDecisionHistory.mockImplementationOnce(
        () => new Promise((resolve) => (finishHistory = resolve)),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(client.improvementDecisionHistory).toHaveBeenCalledTimes(2);
      client.improvementDecisionPending.mockResolvedValue({
        request: { ...request, repository: '/other', proposalId: 'other', requestId: 'B' },
        preview: nextPreview,
        expiresAt: Date.now() + 10000,
      });
      await act(async () => {
        view.rerender(<DecisionPanel api={client} confirmationId="B" />);
      });
      expect(screen.getByText('B diff')).toBeDefined();
      const historyReads = client.improvementDecisionHistory.mock.calls.length;
      const previewReads = client.improvementDecisionPreview.mock.calls.length;
      await act(async () => {
        finishHistory([]);
      });
      expect(client.improvementDecisionHistory).toHaveBeenCalledTimes(historyReads);
      expect(client.improvementDecisionPreview).toHaveBeenCalledTimes(previewReads);
      expect(client.improvementDecisionPreview).toHaveBeenCalledTimes(1);
      expect(screen.getByText('B diff')).toBeDefined();
      expect(screen.getByText('B evidence')).toBeDefined();
      expect(screen.queryByText('evidence:1')).toBeNull();
      expect(screen.queryByText(/Saved receipt:/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Confirm this operation' })).toHaveProperty(
        'disabled',
        false,
      );
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['target', 'denied'] as const)(
    'clears a confirmed receipt after %s instead of retaining it on a later load',
    async (reason) => {
      const client = api();
      const { result } = renderHook(() => useDecision(client));
      await act(() => result.current.open('c'));
      client.improvementDecisionHistory.mockRejectedValueOnce(new Error('History failed'));
      await act(() => result.current.confirm());
      expect(result.current.receipt?.id).toBe(receipt.id);
      if (reason === 'denied') {
        client.improvementDecisionHistory.mockRejectedValueOnce(new ApiError(403, 'Denied'));
        await act(() => result.current.load('/repo', 'p'));
        expect(result.current.error).toBe('Denied');
      } else {
        client.improvementDecisionHistory.mockRejectedValueOnce(new Error('Other target failed'));
        await act(() => result.current.load('/other', 'other'));
      }
      expect(result.current.receipt).toBeNull();
      expect(result.current.preview).toBeNull();
      expect(result.current.history).toEqual([]);
      await act(() => result.current.load('/repo', 'p'));
      expect(result.current.receipt).toBeNull();
      expect(result.current.history).toEqual([]);
    },
  );

  it.each([false, true])(
    'retains a confirmed receipt on same-target reload with empty history (deep link=%s)',
    async (deepLink) => {
      const client = api();
      render(
        <DecisionPanel
          api={client}
          repository="/repo"
          proposalId="p"
          confirmationId={deepLink ? 'c' : undefined}
        />,
      );
      if (!deepLink) fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));
      const confirm = await screen.findByRole('button', { name: 'Confirm this operation' });
      client.improvementDecisionHistory.mockRejectedValueOnce(new Error('History failed'));
      fireEvent.click(confirm);
      await screen.findByText('History failed');
      client.improvementDecisionHistory.mockRejectedValueOnce(new Error('Reload failed'));
      fireEvent.click(screen.getByRole('button', { name: 'Reload preview / receipts' }));
      await screen.findByText('Reload failed');
      expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Reload preview / receipts' }));
      await waitFor(() => expect(screen.queryByText('Reload failed')).toBeNull());
      expect(screen.getByText(/Saved receipt: saved-receipt/)).toBeDefined();
      expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Confirm this operation' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Roll back' })).toBeNull();
      expect(client.improvementDecisionConfirm).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['accept', 'reject'] as const)(
    'immediately disables pending %s when history belongs to another request',
    async (action) => {
      const client: ImprovementDecisionsApi = {
        ...api(),
        improvementDecisionHistory: vi.fn(async () => [{ ...receipt, requestId: 'other' }]),
        improvementDecisionPending: vi.fn(async () => ({
          request: { ...request, action },
          preview,
          expiresAt: Date.now() + 1000,
        })),
      };
      render(<DecisionPanel api={client} confirmationId="c" />);
      const confirm = await screen.findByRole('button', { name: 'Confirm this operation' });
      await waitFor(() => expect(confirm).toHaveProperty('disabled', true));
      fireEvent.click(confirm);
      expect(client.improvementDecisionConfirm).not.toHaveBeenCalled();
      expect(client.improvementDecisionHistory).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['accept', 'reject'] as const)(
    'guards direct %s submit against an already known competing decision without polling',
    async (action) => {
      const client: ImprovementDecisionsApi = {
        ...api(),
        improvementDecisionHistory: vi.fn(async () => [{ ...receipt, requestId: 'other' }]),
        improvementDecisionPending: vi.fn(async () => ({
          request: { ...request, action },
          preview,
          expiresAt: Date.now() + 1000,
        })),
      };
      const { result } = renderHook(() => useDecision(client));
      await act(async () => {
        await result.current.open('c');
      });
      await act(async () => {
        await result.current.confirm();
      });
      expect(client.improvementDecisionConfirm).not.toHaveBeenCalled();
      expect(result.current.preview).toEqual(preview);
    },
  );

  it('polls on a stable interval despite frequent rerenders, using the latest callback', async () => {
    const client = api();
    const initial = vi.fn(async () => {});
    const latest = vi.fn(async () => {});
    vi.useFakeTimers();
    try {
      const view = renderHook(
        ({ live }) => useDecisionTarget({ ...useDecision(client), live }, '', ''),
        { initialProps: { live: initial } },
      );
      for (let second = 0; second < 4; second++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });
        view.rerender({ live: latest });
      }
      expect(latest).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(initial).not.toHaveBeenCalled();
      expect(latest).toHaveBeenCalledTimes(1);
      view.unmount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(latest).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears a failed confirm history error when live history recovers and enables rollback', async () => {
    const client = api();
    const props = { api: client, confirmationId: 'c' };
    const view = render(<DecisionPanel {...props} refreshKey={1} />);
    const confirm = await screen.findByRole('button', { name: 'Confirm this operation' });
    client.improvementDecisionHistory.mockRejectedValueOnce(new Error('History failed'));
    fireEvent.click(confirm);
    await screen.findByText('History failed');
    client.improvementDecisionHistory.mockResolvedValue([receipt]);
    view.rerender(<DecisionPanel {...props} refreshKey={2} />);
    const rollback = await screen.findByRole('button', { name: 'Roll back' });
    await waitFor(() => expect(rollback).toHaveProperty('disabled', false));
    expect(screen.queryByText('History failed')).toBeNull();
    expect(screen.getByText(/Saved receipt: saved-receipt/)).toBeDefined();
  });

  it('invalidates a conflicted request until a fresh preview succeeds, including deep links', async () => {
    const client = api();
    client.improvementDecisionConfirm.mockRejectedValue(new ApiError(409, 'Conflict'));
    render(<DecisionPanel api={client} confirmationId="c" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm this operation' }));
    await screen.findByText('Conflict');
    client.improvementDecisionPreview.mockRejectedValueOnce(new Error('Preview failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Reload preview / receipts' }));
    await screen.findByText('Preview failed');
    fireEvent.click(screen.getByRole('button', { name: 'Reload preview / receipts' }));
    await screen.findByRole('button', { name: 'Accept' });
    expect(client.improvementDecisionPending).toHaveBeenCalledTimes(1);
    expect(client.improvementDecisionPreview).toHaveBeenLastCalledWith('/repo', 'p');
  });

  it('requires new consent after a request conflict', async () => {
    const client = api();
    client.improvementDecisionRequest.mockRejectedValueOnce(new ApiError(409, 'Conflict'));
    render(<DecisionPanel api={client} repository="/repo" proposalId="p" embedded />);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    await screen.findByText('Conflict');
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reload preview / receipts' }));
    await screen.findByRole('button', { name: 'Accept' });
    expect(client.improvementDecisionPreview).toHaveBeenCalledTimes(2);
  });

  it.each([403, 500])('fails closed after live history refresh returns %s', async (status) => {
    const client = api();
    const props = { api: client, repository: '/repo', proposalId: 'p', embedded: true };
    const view = render(<DecisionPanel {...props} refreshKey={1} />);
    await screen.findByRole('button', { name: 'Accept' });
    client.improvementDecisionHistory.mockRejectedValue(new ApiError(status, 'Refresh failed'));
    view.rerender(<DecisionPanel {...props} refreshKey={2} />);
    await screen.findByText('Refresh failed');
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    if (status === 403) expect(screen.queryByText('evidence:1')).toBeNull();
  });

  it('keeps a confirmed receipt authoritative when the subsequent history read fails', async () => {
    const client = api();
    render(<DecisionPanel api={client} confirmationId="c" />);
    const confirm = await screen.findByRole('button', { name: 'Confirm this operation' });
    client.improvementDecisionHistory.mockRejectedValue(new Error('History failed'));
    fireEvent.click(confirm);
    await screen.findByText(/Saved receipt: saved-receipt/);
    await screen.findByText('History failed');
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Roll back' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirm this operation' })).toBeNull();
  });

  it('clears protected preview when history succeeds but live preview is denied', async () => {
    const client = api();
    const props = { api: client, repository: '/repo', proposalId: 'p', embedded: true };
    const view = render(<DecisionPanel {...props} refreshKey={1} />);
    await screen.findByRole('button', { name: 'Accept' });
    client.improvementDecisionPreview.mockRejectedValue(new ApiError(403, 'Preview denied'));
    view.rerender(<DecisionPanel {...props} refreshKey={2} />);
    await screen.findByText('Preview denied');
    expect(screen.queryByText('evidence:1')).toBeNull();
    expect(screen.queryByText('1 / digest')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  });

  it('does not let a locally confirmed receipt replace a newer external reversal', async () => {
    const client: ImprovementDecisionsApi = {
      ...api(),
      improvementDecisionRequest: vi.fn(async () => receipt),
    };
    const props = { api: client, repository: '/repo', proposalId: 'p', embedded: true };
    const view = render(<DecisionPanel {...props} refreshKey={1} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    await screen.findByText(/Saved receipt: saved-receipt/);
    vi.mocked(client.improvementDecisionHistory).mockResolvedValue([
      {
        ...receipt,
        id: 'external-rollback',
        action: 'rollback',
        decisionId: receipt.id,
        at: 2,
        preview: { ...preview, previewDigest: 'reversed', diff: 'latest external diff' },
      },
    ]);
    view.rerender(<DecisionPanel {...props} refreshKey={2} />);
    await screen.findByText('1 / reversed');
    expect(screen.queryByRole('button', { name: 'Roll back' })).toBeNull();
  });

  it.each(['rollback', 'reset'] as const)(
    'blocks pending %s without current authorization for its source receipt',
    async (action) => {
      const client: ImprovementDecisionsApi = {
        ...api(),
        improvementDecisionHistory: vi.fn(async (): Promise<DecisionReceipt[]> => [
          {
            ...receipt,
            action: action === 'rollback' ? 'accept' : 'reject',
            authorizedActions: { rollback: false, reset: false },
          },
        ]),
        improvementDecisionPending: vi.fn(async () => ({
          request: { ...request, action, decisionId: receipt.id },
          preview,
          expiresAt: Date.now() + 1000,
        })),
      };
      render(<DecisionPanel api={client} confirmationId="c" />);
      const confirm = await screen.findByRole('button', { name: 'Confirm this operation' });
      expect(confirm).toHaveProperty('disabled', true);
      fireEvent.click(confirm);
      expect(client.improvementDecisionConfirm).not.toHaveBeenCalled();
    },
  );

  it('polls history without a research revision and invalidates externally reversed consent', async () => {
    const client: ImprovementDecisionsApi = {
      ...api(),
      improvementDecisionHistory: vi.fn(async () => [receipt]),
      improvementDecisionPending: vi.fn(async () => ({
        request: { ...request, action: 'rollback' as const, decisionId: receipt.id },
        preview,
        expiresAt: Date.now() + 1000,
      })),
    };
    vi.useFakeTimers();
    try {
      await act(async () => {
        render(<DecisionPanel api={client} confirmationId="c" />);
      });
      expect(screen.getByRole('button', { name: 'Confirm this operation' })).toBeDefined();
      vi.mocked(client.improvementDecisionHistory).mockResolvedValue([
        { ...receipt, id: 'reversal', action: 'rollback', decisionId: receipt.id },
        receipt,
      ]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(screen.queryByRole('button', { name: 'Confirm this operation' })).toBeNull();
      expect(screen.getByText('1 / digest')).toBeDefined();
      expect(client.improvementDecisionPreview).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshes cross-tab receipts on a research revision and removes rollback after reversal', async () => {
    const client = api();
    const props = { api: client, repository: '/repo', proposalId: 'p', embedded: true };
    const view = render(<DecisionPanel {...props} refreshKey={1} />);
    await screen.findByRole('button', { name: 'Accept' });
    client.improvementDecisionHistory.mockResolvedValue([receipt]);
    view.rerender(<DecisionPanel {...props} refreshKey={2} />);
    await screen.findByRole('button', { name: 'Roll back' });
    client.improvementDecisionHistory.mockResolvedValue([
      { ...receipt, id: 'reversal', action: 'rollback', decisionId: receipt.id },
      receipt,
    ]);
    view.rerender(<DecisionPanel {...props} refreshKey={3} />);
    await screen.findByText(/reversal \/ digest/);
    expect(screen.queryByRole('button', { name: 'Roll back' })).toBeNull();
  });

  it.each([false, true])(
    'offers retry after an initial read failure (confirmation=%s)',
    async (confirmation) => {
      const client = api();
      client.improvementDecisionHistory.mockRejectedValueOnce(new Error('Read failed'));
      render(
        <DecisionPanel
          api={client}
          repository="/repo"
          proposalId="p"
          embedded
          confirmationId={confirmation ? 'c' : undefined}
        />,
      );
      await screen.findByText('Read failed');
      fireEvent.click(screen.getByRole('button', { name: 'Reload preview / receipts' }));
      await screen.findByRole('button', {
        name: confirmation ? 'Confirm this operation' : 'Accept',
      });
      expect(screen.queryByText('Read failed')).toBeNull();
    },
  );

  it('does not offer receipt controls to a read-only viewer', async () => {
    const client = api();
    client.improvementDecisionHistory.mockResolvedValue([
      { ...receipt, authorizedActions: { rollback: false, reset: false } },
      {
        ...receipt,
        id: 'rejected',
        action: 'reject',
        authorizedActions: { rollback: false, reset: false },
      },
    ]);
    render(
      <DecisionPanel
        api={client}
        repository="/repo"
        proposalId="p"
        embedded
        acceptanceBlocked="Read only"
        allowReject={false}
      />,
    );
    await screen.findByText(/saved-receipt \/ digest/);
    expect(screen.queryByRole('button', { name: 'Roll back' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset suppression' })).toBeNull();
  });

  it.each(['accept', 'reject', 'rollback'] as const)(
    'refreshes a deep-linked %s confirmation without changing its operation',
    async (action) => {
      const client: ImprovementDecisionsApi = {
        ...api(),
        improvementDecisionHistory: vi.fn(async () => (action === 'rollback' ? [receipt] : [])),
        improvementDecisionPending: vi.fn(async () => ({
          request:
            action === 'rollback'
              ? { ...request, action, decisionId: receipt.id }
              : { ...request, action, ...(action === 'reject' ? { reason: 'Not suitable' } : {}) },
          preview,
          expiresAt: Date.now() + 1000,
        })),
      };
      render(<DecisionPanel api={client} confirmationId="cli-mcp-confirmation" />);
      const refresh = await screen.findByRole('button', { name: 'Reload preview / receipts' });
      await waitFor(() => expect((refresh as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(refresh);
      await waitFor(() => expect(client.improvementDecisionPending).toHaveBeenCalledTimes(2));
      const confirm = await screen.findByRole('button', { name: 'Confirm this operation' });
      await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
      expect(client.improvementDecisionPending).toHaveBeenLastCalledWith('cli-mcp-confirmation');
      expect(client.improvementDecisionPreview).not.toHaveBeenCalled();
      expect(client.improvementDecisionRequest).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
      if (action === 'reject') expect(screen.getByText('Not suitable')).toBeDefined();
      expect(screen.getByText(action === 'rollback' ? '+old -new' : '-old +new')).toBeDefined();
      fireEvent.click(confirm);
      await waitFor(() =>
        expect(client.improvementDecisionConfirm).toHaveBeenCalledWith('cli-mcp-confirmation'),
      );
    },
  );
  it('keeps the apply failure separate when refreshing history also fails, then replays the same confirmation', async () => {
    const client = api();
    client.improvementDecisionConfirm.mockRejectedValueOnce(new Error('Original apply failure'));
    render(<DecisionPanel api={client} confirmationId="c" />);
    const confirm = await screen.findByRole('button', { name: 'Confirm this operation' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    client.improvementDecisionHistory.mockRejectedValueOnce(new Error('History refresh failure'));
    fireEvent.click(confirm);
    await screen.findByText('Original apply failure');
    expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toEqual([
      'Original apply failure',
      'History refresh failure',
    ]);
    expect(screen.queryByText(/Saved receipt:/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm this operation' }));
    await screen.findByText(/Saved receipt: saved-receipt/);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(client.improvementDecisionConfirm.mock.calls).toEqual([['c'], ['c']]);
  });
  it('shows the original stale pending preview and disables acceptance confirmation', async () => {
    const client = api();
    client.improvementDecisionPending.mockImplementation(async () => ({
      request,
      preview,
      expiresAt: Date.now() + 1000,
      staleReason: 'The original preview is stale; accept is blocked',
    }));
    render(<DecisionPanel api={client} confirmationId="c" />);
    await screen.findByText('The original preview is stale; accept is blocked');
    expect(
      (screen.getByRole('button', { name: 'Confirm this operation' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.getByText('1 / digest')).toBeTruthy();
    expect(client.improvementDecisionConfirm).not.toHaveBeenCalled();
  });
  it('handles a durable request replay without requesting another pending approval', async () => {
    const client: ImprovementDecisionsApi = {
      ...api(),
      improvementDecisionRequest: vi.fn(async () => receipt),
    };
    render(<DecisionPanel api={client} repository="/repo" proposalId="p" />);
    const accept = await screen.findByRole('button', { name: 'Accept' });
    await waitFor(() => expect((accept as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(accept);
    await screen.findByText('Saved receipt: saved-receipt', { exact: false });
    expect(client.improvementDecisionPending).not.toHaveBeenCalled();
    expect(client.improvementDecisionConfirm).not.toHaveBeenCalled();
  });
  it('keeps rejection available when no verified publication projection exists', async () => {
    const client = api();
    client.improvementDecisionPreview.mockResolvedValue({ ...preview, rejectionOnly: true });
    render(<DecisionPanel api={client} repository="/repo" proposalId="p" />);
    await screen.findByText(/verified publication preview is unavailable/);
    expect((screen.getByRole('button', { name: 'Accept' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Reject' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
  });
  it('shows exact source, scope, diff and evidence; requests then separately confirms', async () => {
    const client = api();
    render(<DecisionPanel api={client} repository="/repo" proposalId="p" />);
    expect(await screen.findByText('-old +new', { exact: false })).toBeDefined();
    expect(screen.getByText('managed:project/feature (managed)')).toBeDefined();
    expect(screen.getByText('evidence:1')).toBeDefined();
    expect(screen.getByText('Version hashes')).toBeDefined();
    expect(screen.getByText('Version hash before')).toBeDefined();
    expect(screen.getByText('Version hash after')).toBeDefined();
    expect(screen.getByText('a'.repeat(64))).toBeDefined();
    expect(screen.getByText('b'.repeat(64))).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await screen.findByRole('button', { name: 'Confirm this operation' });
    expect(client.improvementDecisionConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm this operation' }));
    await screen.findByText(/Saved receipt: saved-receipt/);
    expect(client.improvementDecisionConfirm).toHaveBeenCalledWith('c');
  });
  it('guards immediate double clicks and never marks a pending write accepted', async () => {
    const client = api();
    let finish!: (value: DecisionReceipt) => void;
    client.improvementDecisionConfirm.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<DecisionPanel api={client} confirmationId="c" />);
    const button = await screen.findByRole('button', { name: 'Confirm this operation' });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);
    fireEvent.click(button);
    expect(client.improvementDecisionConfirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Saved receipt:/)).toBeNull();
    finish(receipt);
    await screen.findByText(/Saved receipt: saved-receipt/);
  });
  it.each(['Proposal preview is stale', 'skills.reference: invalid skill'])(
    'preserves the card and shows %s without optimistic acceptance',
    async (error) => {
      const client = api();
      client.improvementDecisionConfirm.mockRejectedValue(new Error(error));
      render(<DecisionPanel api={client} confirmationId="c" />);
      const button = await screen.findByRole('button', { name: 'Confirm this operation' });
      await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(button);
      expect((await screen.findByRole('alert')).textContent).toContain(error);
      expect(screen.queryByText(/Saved receipt:/)).toBeNull();
      expect(client.improvementDecisionHistory).toHaveBeenCalledTimes(2);
    },
  );
  it('reloads a durable receipt after a lost response and offers conditional rollback', async () => {
    const client = api();
    client.improvementDecisionHistory.mockResolvedValue([receipt]);
    render(<DecisionPanel api={client} repository="/repo" proposalId="p" />);
    const button = await screen.findByRole('button', { name: 'Roll back' });
    expect(client.improvementDecisionPreview).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() =>
      expect(client.improvementDecisionRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'rollback',
          decisionId: receipt.id,
          previewDigest: 'digest',
        }),
      ),
    );
    expect(client.improvementDecisionConfirm).not.toHaveBeenCalled();
  });
  it.each(['history', 'preview', 'confirmation'])(
    'clears the previous target when loading the next %s fails',
    async (failure) => {
      const client = api();
      const view = render(<DecisionPanel api={client} confirmationId="c" />);
      await screen.findByRole('button', { name: 'Confirm this operation' });
      if (failure === 'history')
        client.improvementDecisionHistory.mockRejectedValue(new Error('load failed'));
      if (failure === 'preview')
        client.improvementDecisionPreview.mockRejectedValue(new Error('load failed'));
      if (failure === 'confirmation')
        client.improvementDecisionPending.mockRejectedValue(new Error('load failed'));
      view.rerender(
        failure === 'confirmation' ? (
          <DecisionPanel api={client} confirmationId="other" />
        ) : (
          <DecisionPanel api={client} repository="/other" proposalId="other" />
        ),
      );
      expect((await screen.findByRole('alert')).textContent).toBe('load failed');
      expect(screen.queryByText('evidence:1')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Confirm this operation' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    },
  );
  it.each(['success', 'failure'])(
    'keeps the latest confirmation when the old request ends with %s',
    async (result) => {
      const client = api();
      let resolve!: (
        value: Awaited<ReturnType<ReturnType<typeof api>['improvementDecisionPending']>>,
      ) => void;
      let reject!: (reason: Error) => void;
      client.improvementDecisionPending.mockImplementationOnce(
        () =>
          new Promise((yes, no) => {
            resolve = yes;
            reject = no;
          }),
      );
      client.improvementDecisionPending.mockResolvedValue({
        request,
        preview: { ...preview, diff: 'latest preview' },
        expiresAt: Date.now() + 1000,
      });
      const view = render(<DecisionPanel api={client} confirmationId="old" />);
      view.rerender(<DecisionPanel api={client} confirmationId="latest" />);
      await screen.findByText('latest preview');
      await act(async () => {
        if (result === 'failure') reject(new Error('old failure'));
        else resolve({ request, preview, expiresAt: Date.now() + 1000 });
      });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText('-old +new', { exact: false })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Confirm this operation' }));
      await waitFor(() => expect(client.improvementDecisionConfirm).toHaveBeenCalledWith('latest'));
    },
  );
  it('renders the rollback publication diff and saved evidence in its history entry', async () => {
    const client = api();
    client.improvementDecisionHistory.mockResolvedValue([
      {
        ...receipt,
        id: 'rollback-receipt',
        action: 'rollback',
        decisionId: receipt.id,
        publication: { diff: '-new\n+old' },
      },
      receipt,
    ]);
    render(<DecisionPanel api={client} repository="/repo" proposalId="p" />);
    const id = await screen.findByText(/rollback-receipt \/ digest/);
    const entry = within(id.closest('li')!);
    expect(entry.getByText('-new +old', { exact: false })).toBeDefined();
    expect(entry.getByText('evidence:1')).toBeDefined();
    expect(entry.getByText('comparison:1')).toBeDefined();
    expect(entry.queryByText('-old +new', { exact: false })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Roll back' })).toBeNull();
  });
  it.each([
    ['repository', 'preview'],
    ['proposal', 'preview'],
    ['repository', 'pending'],
    ['proposal', 'pending'],
    ['repository', 'history'],
    ['proposal', 'history'],
  ])(
    'hides %s target actions in %s state immediately on typing B before Load',
    async (field, state) => {
      const client = api();
      if (state === 'history') client.improvementDecisionHistory.mockResolvedValue([receipt]);
      render(<DecisionPanel api={client} repository="/repo" proposalId="p" />);
      await screen.findByText('managed:project/feature (managed)');
      await waitFor(() =>
        expect(
          (screen.getByRole('button', { name: 'Load preview' }) as HTMLButtonElement).disabled,
        ).toBe(false),
      );
      if (state === 'pending') {
        fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
        await screen.findByRole('button', { name: 'Confirm this operation' });
      }
      const requests = client.improvementDecisionRequest.mock.calls.length;
      const inputs = screen.getAllByRole('textbox');
      fireEvent.change(inputs[field === 'repository' ? 0 : 1]!, { target: { value: 'B' } });
      for (const name of [
        'Accept',
        'Reject',
        'Confirm this operation',
        'Roll back',
        'Reset suppression',
      ]) {
        expect(screen.queryByRole('button', { name })).toBeNull();
      }
      expect(screen.queryByText('managed:project/feature (managed)')).toBeNull();
      expect(client.improvementDecisionRequest).toHaveBeenCalledTimes(requests);
      expect(client.improvementDecisionConfirm).not.toHaveBeenCalled();
      expect(client.improvementDecisionPreview).toHaveBeenCalledTimes(state === 'history' ? 0 : 1);
    },
  );
  it('opens confirmations in a separate mode without editable target fields', async () => {
    render(<DecisionPanel api={api()} confirmationId="c" />);
    const confirm = await screen.findByRole('button', { name: 'Confirm this operation' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('/repo')).toBeDefined();
  });

  it('hides disallowed rejection and blocks its pending confirmation after permission loss', async () => {
    const client: ImprovementDecisionsApi = {
      ...api(),
      improvementDecisionPending: vi.fn(async () => ({
        request: { ...request, action: 'reject' as const },
        preview,
        expiresAt: Date.now() + 1000,
      })),
    };
    const props = {
      api: client,
      repository: '/repo',
      proposalId: 'p',
      embedded: true,
      acceptanceBlocked: 'Insufficient signal',
    };
    const view = render(<DecisionPanel {...props} allowReject={false} />);
    await screen.findByRole('button', { name: 'Accept' });
    expect(screen.getByRole('button', { name: 'Accept' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Rejection reason (optional)' })).toBeNull();
    view.rerender(<DecisionPanel {...props} allowReject />);
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    const confirm = await screen.findByRole('button', { name: 'Confirm this operation' });
    await waitFor(() => expect(confirm).toHaveProperty('disabled', false));
    view.rerender(<DecisionPanel {...props} allowReject={false} />);
    expect(confirm).toHaveProperty('disabled', true);
    fireEvent.click(confirm);
    expect(client.improvementDecisionConfirm).not.toHaveBeenCalled();
    expect(client.improvementDecisionPreview).toHaveBeenCalledTimes(1);
  });

  it.each(['Proposal is stale', 'Comparison failed', 'Insufficient signal'])(
    'embeds the card without ID entry and blocks acceptance for %s, not rejection',
    async (acceptanceBlocked) => {
      const client: ImprovementDecisionsApi = {
        ...api(),
        improvementDecisionPending: vi.fn(async () => ({
          request: { ...request, action: 'reject' as const },
          preview,
          expiresAt: Date.now() + 1000,
        })),
      };
      const onCommitted = vi.fn();
      render(
        <DecisionPanel
          api={client}
          repository="/repo"
          proposalId="p"
          embedded
          acceptanceBlocked={acceptanceBlocked}
          onCommitted={onCommitted}
        />,
      );
      expect(await screen.findByRole('alert')).toHaveProperty('textContent', acceptanceBlocked);
      expect(screen.queryByRole('button', { name: 'Load preview' })).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Repository' })).toBeNull();
      const accept = screen.getByRole('button', { name: 'Accept' });
      expect(accept).toHaveProperty('disabled', true);
      fireEvent.click(accept);
      expect(client.improvementDecisionRequest).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
      const confirm = await screen.findByRole('button', { name: 'Confirm this operation' });
      await waitFor(() => expect(confirm).toHaveProperty('disabled', false));
      expect(onCommitted).not.toHaveBeenCalled();
      fireEvent.click(confirm);
      await waitFor(() => expect(onCommitted).toHaveBeenCalledTimes(1));
      expect(client.improvementDecisionRequest).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'reject', repository: '/repo', proposalId: 'p' }),
      );
    },
  );

  it('keeps history and conditional rollback available with an acceptance blocker', async () => {
    const client: ImprovementDecisionsApi = {
      ...api(),
      improvementDecisionHistory: vi.fn(async () => [receipt]),
      improvementDecisionPending: vi.fn(async () => ({
        request: { ...request, action: 'rollback' as const, decisionId: receipt.id },
        preview,
        expiresAt: Date.now() + 1000,
      })),
    };
    render(
      <DecisionPanel
        api={client}
        repository="/repo"
        proposalId="p"
        embedded
        acceptanceBlocked="Insufficient signal"
        allowRollback
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Roll back' }));
    const confirm = await screen.findByRole('button', { name: 'Confirm this operation' });
    await waitFor(() => expect(confirm).toHaveProperty('disabled', false));
    fireEvent.click(confirm);
    await waitFor(() => expect(client.improvementDecisionConfirm).toHaveBeenCalledWith('c'));
  });

  it('does not rebind a pending preview on live blocker/callback changes; a fresh preview needs new consent', async () => {
    const client = api();
    const onCommitted = vi.fn();
    const view = render(<DecisionPanel api={client} repository="/repo" proposalId="p" embedded />);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    await screen.findByRole('button', { name: 'Confirm this operation' });
    client.improvementDecisionPreview.mockResolvedValue({
      ...preview,
      expectedRevision: 2,
      previewDigest: 'new-digest',
      diff: 'new live diff',
    });
    view.rerender(
      <DecisionPanel
        api={{ ...client }}
        repository="/repo"
        proposalId="p"
        embedded
        acceptanceBlocked="Comparison changed"
        onCommitted={onCommitted}
      />,
    );
    expect(screen.getByRole('button', { name: 'Confirm this operation' })).toHaveProperty(
      'disabled',
      true,
    );
    expect(screen.getByText('1 / digest')).toBeDefined();
    expect(screen.queryByText('new live diff')).toBeNull();
    expect(client.improvementDecisionPreview).toHaveBeenCalledTimes(1);
    expect(client.improvementDecisionPending).toHaveBeenCalledTimes(1);
    expect(onCommitted).not.toHaveBeenCalled();
    view.rerender(
      <DecisionPanel
        api={client}
        repository="/repo"
        proposalId="p"
        embedded
        onCommitted={onCommitted}
      />,
    );
    expect(screen.getByRole('button', { name: 'Confirm this operation' })).toHaveProperty(
      'disabled',
      false,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reload preview / receipts' }));
    await screen.findByText('new live diff');
    expect(screen.queryByRole('button', { name: 'Confirm this operation' })).toBeNull();
    expect(client.improvementDecisionConfirm).not.toHaveBeenCalled();
    expect(client.improvementDecisionRequest).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() =>
      expect(client.improvementDecisionRequest).toHaveBeenLastCalledWith(
        expect.objectContaining({ expectedRevision: 2, previewDigest: 'new-digest' }),
      ),
    );
    expect(onCommitted).not.toHaveBeenCalled();
  });

  it('refreshes the parent once for a durable request replay without a second confirmation', async () => {
    const onCommitted = vi.fn();
    const client: ImprovementDecisionsApi = {
      ...api(),
      improvementDecisionRequest: vi.fn(async () => receipt),
    };
    render(
      <DecisionPanel
        api={client}
        repository="/repo"
        proposalId="p"
        embedded
        onCommitted={onCommitted}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(onCommitted).toHaveBeenCalledTimes(1));
    expect(client.improvementDecisionConfirm).not.toHaveBeenCalled();
  });
});
