// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ImprovementSettingsView } from '../../src/feature/swarm-config/types/improvements/index.ts';
import { ImprovementSettings } from '../src/features/settings/improvements/ImprovementSettings.tsx';
import type { ImprovementsApi } from '../src/shared/api/catalog/improvementsApi.ts';
import { act, cleanup, fireEvent, render, screen, waitFor } from './render.tsx';

afterEach(cleanup);

const budget = {
  cost: 0,
  tokens: 0,
  per_attempt_cost: 0,
  per_attempt_tokens: 0,
  attempts: 1,
  timeout: 60,
  concurrency: 1,
};
function view(): ImprovementSettingsView {
  return {
    raw: {},
    global: { mode: 'automatic_probes' },
    project: {},
    revision: 'file-v1',
    origins: { mode: ['global', 'project'] },
    reason: { code: 'project_opt_in_required' },
    effective: {
      mode: 'off',
      scope: { level: 'project', repository: '/repo' },
      revision: 'policy-v1',
      origins: { mode: ['global', 'project'] },
      unavailableReason: { code: 'project_opt_in_required' },
      history_window: 86400,
      min_roots: 2,
      analysis_period: 3600,
      cooldown: 3600,
      agent: null,
      provider: null,
      model: null,
      projects: [],
      pipelines: [],
      changes: [],
      limits: {
        analysis: budget,
        generation: budget,
        probes: { per_root: 12, per_experiment: 12, per_window: 24, concurrency: 1 },
      },
    },
  };
}
function api(): ImprovementsApi {
  const unusedDecision = vi.fn(async () => {
    throw new Error('Unexpected decision in settings test');
  });
  return {
    improvementDecisionPreview: unusedDecision,
    improvementDecisionHistory: unusedDecision,
    improvementDecisionRequest: unusedDecision,
    improvementDecisionPending: unusedDecision,
    improvementDecisionConfirm: unusedDecision,
    improvementSettingsGet: vi.fn(async () => view()),
    improvementSettingsSet: vi.fn(async (_scope, patch) => ({
      ...view(),
      raw: patch,
      revision: 'file-v2',
    })),
  };
}

describe('AIP improvement settings', () => {
  it('requires explicit project consent and shows both levels, effective policy, origin and reason', async () => {
    const client = api();
    render(<ImprovementSettings api={client} scope="project" repository="/repo" />);
    const checkbox = await screen.findByRole('checkbox');
    expect((checkbox as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Mode') as HTMLSelectElement).disabled).toBe(true);
    expect(screen.getByText('Global policy')).toBeTruthy();
    expect(screen.getByText('Project policy')).toBeTruthy();
    expect(screen.getByText('Effective policy')).toBeTruthy();
    expect(screen.getByText('Value origins')).toBeTruthy();
    expect(screen.getByText('policy-v1')).toBeTruthy();
    fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText('Mode'), { target: { value: 'automatic_probes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(client.improvementSettingsSet).toHaveBeenCalledWith(
        { level: 'project', repository: '/repo' },
        { mode: 'automatic_probes' },
        'file-v1',
      ),
    );
    expect(await screen.findByText('Saved')).toBeTruthy();
  });

  it('writes only the global level and can disable it explicitly', async () => {
    const client = api();
    render(<ImprovementSettings api={client} scope="global" repository="/repo" />);
    await screen.findByRole('checkbox');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(client.improvementSettingsSet).toHaveBeenCalledWith(
        { level: 'global' },
        { mode: 'off' },
        'file-v1',
      ),
    );
  });

  it('shows a rejected save without false success or lost edits', async () => {
    const client = api();
    client.improvementSettingsSet = vi.fn(async () => {
      throw new Error('revision conflict');
    });
    render(<ImprovementSettings api={client} scope="project" repository="/repo" />);
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('revision conflict')).toBeTruthy();
    expect(screen.queryByText('Saved')).toBeNull();
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
  });

  it('never writes malformed policy or a hidden mode override', async () => {
    const client = api();
    render(<ImprovementSettings api={client} scope="project" repository="/repo" />);
    const fields = await screen.findByLabelText('Policy fields (JSON)');
    fireEvent.change(fields, { target: { value: '{"mode":"automatic_probes"}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Policy fields must be a JSON object/)).toBeTruthy();
    expect(client.improvementSettingsSet).not.toHaveBeenCalled();
  });

  it.each(['success', 'failure'] as const)(
    'ignores a late save %s after changing project scope',
    async (outcome) => {
      const client = api();
      const pending = Promise.withResolvers<ImprovementSettingsView>();
      client.improvementSettingsSet = vi.fn(() => pending.promise);
      const onDirty = vi.fn();
      const rendered = render(
        <ImprovementSettings api={client} scope="project" repository="/a" onDirty={onDirty} />,
      );
      fireEvent.click(await screen.findByRole('checkbox'));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      rendered.rerender(
        <ImprovementSettings api={client} scope="project" repository="/b" onDirty={onDirty} />,
      );
      await waitFor(() =>
        expect(client.improvementSettingsGet).toHaveBeenCalledWith({
          level: 'project',
          repository: '/b',
        }),
      );
      const fields = await screen.findByLabelText('Policy fields (JSON)');
      fireEvent.change(fields, { target: { value: '{"cooldown":900}' } });
      onDirty.mockClear();
      await act(async () => {
        if (outcome === 'success')
          pending.resolve({ ...view(), raw: { mode: 'automatic_probes' } });
        else pending.reject(new Error('old project failure'));
      });
      expect((screen.getByLabelText('Policy fields (JSON)') as HTMLTextAreaElement).value).toBe(
        '{"cooldown":900}',
      );
      expect(screen.queryByText('Saved')).toBeNull();
      expect(screen.queryByText('old project failure')).toBeNull();
      expect(onDirty).not.toHaveBeenCalledWith(false);
    },
  );

  it('does not revive an old save when returning to its original scope', async () => {
    const client = api();
    const pending = Promise.withResolvers<ImprovementSettingsView>();
    client.improvementSettingsSet = vi.fn(() => pending.promise);
    const rendered = render(<ImprovementSettings api={client} scope="global" repository={null} />);
    await screen.findByRole('checkbox');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    rendered.rerender(<ImprovementSettings api={client} scope="project" repository="/b" />);
    await screen.findByRole('checkbox');
    rendered.rerender(<ImprovementSettings api={client} scope="global" repository={null} />);
    await screen.findByRole('checkbox');
    await act(async () => pending.resolve({ ...view(), raw: { mode: 'automatic_probes' } }));
    expect(screen.queryByText('Saved')).toBeNull();
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  });
});
