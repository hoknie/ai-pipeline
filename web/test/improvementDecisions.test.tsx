// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from './render.tsx';
import { DecisionPanel } from '../src/features/improvements/index.ts';
import type {
  DecisionPreview,
  DecisionReceipt,
} from '../../src/presentation/ipc/contract/index.ts';
import type { ImprovementDecisionsApi } from '../src/shared/api/catalog/improvementDecisionsApi.ts';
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
  it.each(['accept', 'reject', 'rollback'] as const)(
    'refreshes a deep-linked %s confirmation without changing its operation',
    async (action) => {
      const client: ImprovementDecisionsApi = {
        ...api(),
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
});
