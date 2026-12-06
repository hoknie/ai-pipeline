// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from './render.tsx';
import { DecisionPanel } from '../src/features/improvements/index.ts';
import type { ImprovementDecisionsApi } from '../src/shared/api/catalog/improvementDecisionsApi.ts';
import { decisionsFixture } from '../../test/feature/improvements/decisions-fixture.ts';

it('recovers an actually committed decision through history after losing its response, without a second effect', async () => {
  const fixture = decisionsFixture();
  try {
    const input = await fixture.input('browser-confirmation');
    const request = { ...input, action: 'accept' as const };
    const preview = await fixture.decisions.preview(input, fixture.context);
    let loseResponse = true;
    const client: ImprovementDecisionsApi = {
      improvementDecisionPreview: vi.fn(async () => preview),
      improvementDecisionHistory: vi.fn((repository, proposalId) =>
        fixture.decisions.history({ repository, proposalId }, fixture.context),
      ),
      improvementDecisionRequest: vi.fn(async () => ({
        status: 'confirmation_required' as const,
        confirmationId: 'c',
        confirmationPath: '/?improvementConfirmation=c',
        request,
        expiresAt: Date.now() + 1000,
      })),
      improvementDecisionPending: vi.fn(async () => ({
        request,
        preview,
        expiresAt: Date.now() + 1000,
      })),
      improvementDecisionConfirm: vi.fn(async () => {
        const committed = await fixture.decisions.decide(input, fixture.context);
        if (loseResponse) {
          loseResponse = false;
          throw new Error('Response lost after commit');
        }
        return committed;
      }),
    };
    const view = render(<DecisionPanel api={client} confirmationId="c" />);
    const confirm = await screen.findByRole('button', { name: 'Confirm this operation' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirm);
    await screen.findByText('Response lost after commit');
    await screen.findByRole('button', { name: 'Roll back' });
    expect(screen.queryByText(/Saved receipt:/)).toBeNull();
    const saved = await fixture.decisions.history(input, fixture.context);
    expect(saved).toHaveLength(1);
    expect(fixture.decisions.active('/project')).toHaveLength(1);
    expect(fixture.confirm).toHaveBeenCalledTimes(1);
    // Replaying the same confirmation returns its durable receipt, not another publication.
    fireEvent.click(screen.getByRole('button', { name: 'Confirm this operation' }));
    await screen.findByText(`Saved receipt: ${saved[0]!.id}`, { exact: false });
    expect(fixture.confirm).toHaveBeenCalledTimes(1);
    expect(await fixture.decisions.history(input, fixture.context)).toEqual(saved);
    view.unmount();
    render(<DecisionPanel api={client} repository="/project" proposalId="proposal" />);
    await screen.findByRole('button', { name: 'Roll back' });
    expect(client.improvementDecisionConfirm).toHaveBeenCalledTimes(2);
    expect(fixture.decisions.active('/project')).toHaveLength(1);
    expect(fixture.confirm).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    fixture.database.close();
  }
});
