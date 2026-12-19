// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ImprovementSettingsView } from '../../src/feature/swarm-config/types/improvements/index.ts';
import { ImprovementSettings } from '../src/features/settings/improvements/ImprovementSettings.tsx';
import type { ImprovementsApi } from '../src/shared/api/catalog/improvementsApi.ts';
import {
  improvementsApi,
  ImprovementSettingsRefreshError,
} from '../src/shared/api/catalog/improvementsApi.ts';
import { improvementUpdates } from '../src/shared/api/live/improvements.ts';
import { ApiError } from '../src/shared/api/http.ts';
import i18n from 'i18next';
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
    improvementList: unusedDecision,
    improvementShow: unusedDecision,
    improvementPause: unusedDecision,
    improvementCancel: unusedDecision,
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
  it('does not restore protected settings from a GET started during a denied Save', async () => {
    const client = api();
    const put = Promise.withResolvers<ImprovementSettingsView>();
    const stale = Promise.withResolvers<ImprovementSettingsView>();
    client.improvementSettingsSet = vi.fn(() => put.promise);
    render(<ImprovementSettings api={client} scope="global" repository={null} />);
    await screen.findByRole('checkbox');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    client.improvementSettingsGet = vi.fn(() => stale.promise);
    await act(async () => improvementUpdates.invalidate());
    await act(async () => put.reject(new ApiError(403, 'access revoked')));
    expect(screen.queryByRole('checkbox')).toBeNull();
    await act(async () => stale.resolve(view()));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText('policy-v1')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('access revoked');
  });

  it('keeps clean polling raw values and revisions after a failed recovery-only retry', async () => {
    const client = api();
    const onDirty = vi.fn();
    client.improvementSettingsSet = vi
      .fn()
      .mockRejectedValueOnce(new ImprovementSettingsRefreshError('offline'))
      .mockResolvedValue(view());
    render(<ImprovementSettings api={client} scope="global" repository={null} onDirty={onDirty} />);
    fireEvent.change(await screen.findByLabelText('Cooldown'), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Policy saved; refresh failed: offline');
    client.improvementSettingsGet = vi.fn().mockRejectedValueOnce(new Error('still offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Policy saved; refresh failed: still offline');
    expect(client.improvementSettingsSet).toHaveBeenCalledTimes(1);
    client.improvementSettingsGet = vi.fn(async () => ({
      ...view(),
      raw: { cooldown: 100 },
      revision: 'file-v2',
    }));
    await act(async () => improvementUpdates.invalidate());
    await screen.findByText('Saved');
    client.improvementSettingsGet = vi.fn(async () => ({
      ...view(),
      raw: { cooldown: 200 },
      revision: 'file-v3',
    }));
    await act(async () => improvementUpdates.invalidate());
    expect((screen.getByLabelText('Cooldown') as HTMLInputElement).value).toBe('200');
    expect(onDirty).toHaveBeenLastCalledWith(false);
    fireEvent.change(screen.getByLabelText('Cooldown'), { target: { value: '300' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved');
    expect(client.improvementSettingsSet).toHaveBeenLastCalledWith(
      { level: 'global' },
      { cooldown: 300 },
      'file-v3',
      undefined,
      expect.any(Function),
    );
  });

  it('keeps polling recovery authoritative when the adapter refresh fails later', async () => {
    const refresh = Promise.withResolvers<Response>();
    const put = Promise.withResolvers<Response>();
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: string, init?: RequestInit) => {
        if (init?.method === 'PUT') return put.promise;
        reads++;
        if (reads === 2) return refresh.promise;
        return Promise.resolve(
          new Response(JSON.stringify({ ...view(), raw: { cooldown: reads === 1 ? 0 : 100 } })),
        );
      }),
    );
    try {
      render(<ImprovementSettings api={improvementsApi()} scope="global" repository={null} />);
      fireEvent.change(await screen.findByLabelText('Cooldown'), { target: { value: '100' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await act(async () =>
        put.resolve(new Response(JSON.stringify({ ok: true, revision: 'v2' }))),
      );
      await act(async () => improvementUpdates.invalidate());
      await screen.findByText('Saved');
      await act(async () => refresh.reject(new Error('late refresh failure')));
      expect(screen.getByText('Saved')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect((screen.getByLabelText('Cooldown') as HTMLInputElement).value).toBe('100');
      expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(
        false,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['live read', 'Save'] as const)(
    'preserves a new draft during recovery by %s',
    async (recovery) => {
      const client = api();
      const recovered = { ...view(), revision: 'file-v2', raw: { cooldown: 100 } };
      client.improvementSettingsSet = vi
        .fn()
        .mockRejectedValueOnce(new ImprovementSettingsRefreshError('offline'))
        .mockResolvedValue({ ...recovered, raw: { cooldown: 900 } });
      render(<ImprovementSettings api={client} scope="global" repository={null} />);
      fireEvent.change(await screen.findByLabelText('Cooldown'), { target: { value: '100' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByText('Policy saved; refresh failed: offline');
      fireEvent.change(screen.getByLabelText('Cooldown'), { target: { value: '900' } });
      client.improvementSettingsGet = vi.fn(async () => recovered);
      if (recovery === 'live read') {
        await act(async () => improvementUpdates.invalidate());
        expect((screen.getByLabelText('Cooldown') as HTMLInputElement).value).toBe('900');
        expect(screen.queryByText('Saved')).toBeNull();
      }
      const pending = Promise.withResolvers<ImprovementSettingsView>();
      if (recovery === 'Save') client.improvementSettingsGet = vi.fn(() => pending.promise);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      if (recovery === 'Save') {
        const cooldown = screen.getByLabelText('Cooldown') as HTMLInputElement;
        expect(cooldown.disabled).toBe(true);
        expect(cooldown.value).toBe('900');
        expect(client.improvementSettingsSet).toHaveBeenCalledTimes(1);
        await act(async () => pending.resolve(recovered));
      }
      await screen.findByText('Saved');
      expect(client.improvementSettingsSet).toHaveBeenLastCalledWith(
        { level: 'global' },
        { cooldown: 900 },
        'file-v2',
        undefined,
        expect.any(Function),
      );
    },
  );

  it('preserves a new inheritance reset while refreshing a confirmed write', async () => {
    const client = api();
    client.improvementSettingsSet = vi
      .fn()
      .mockRejectedValueOnce(new ImprovementSettingsRefreshError('offline'))
      .mockResolvedValue(view());
    render(<ImprovementSettings api={client} scope="global" repository={null} />);
    await screen.findByRole('checkbox');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Policy saved; refresh failed: offline');
    fireEvent.click(screen.getByRole('button', { name: 'Return to inheritance: cooldown' }));
    client.improvementSettingsGet = vi.fn(async () => ({
      ...view(),
      revision: 'file-v2',
      raw: { cooldown: 100 },
    }));
    await act(async () => improvementUpdates.invalidate());
    expect((screen.getByLabelText('Cooldown') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved');
    expect(client.improvementSettingsSet).toHaveBeenLastCalledWith(
      { level: 'global' },
      {},
      'file-v2',
      ['cooldown'],
      expect.any(Function),
    );
  });

  it('invalidates a polling read started before PUT confirmation, even when refresh fails', async () => {
    const stale = Promise.withResolvers<Response>();
    const put = Promise.withResolvers<Response>();
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: string, init?: RequestInit) => {
        if (init?.method === 'PUT') return put.promise;
        reads++;
        if (reads === 2) return stale.promise;
        if (reads === 3) return Promise.reject(new Error('offline'));
        return Promise.resolve(new Response(JSON.stringify(view())));
      }),
    );
    try {
      render(<ImprovementSettings api={improvementsApi()} scope="global" repository={null} />);
      await screen.findByRole('checkbox');
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await act(async () => improvementUpdates.invalidate());
      await act(async () =>
        put.resolve(new Response(JSON.stringify({ ok: true, revision: 'v2' }))),
      );
      await screen.findByText('Policy saved; refresh failed: offline');
      await act(async () =>
        stale.resolve(new Response(JSON.stringify({ ...view(), raw: { cooldown: 123 } }))),
      );
      expect(screen.getByText('Policy saved; refresh failed: offline')).toBeTruthy();
      expect((screen.getByLabelText('Cooldown') as HTMLInputElement).value).not.toBe('123');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([401, 403, 404])(
    'clears protected settings on a denied GET (%s) after a write error',
    async (status) => {
      const client = api();
      client.improvementSettingsSet = vi.fn().mockRejectedValue(new Error('write conflict'));
      render(<ImprovementSettings api={client} scope="global" repository={null} />);
      await screen.findByRole('checkbox');
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByText('write conflict');
      client.improvementSettingsGet = vi
        .fn()
        .mockRejectedValue(new ApiError(status, 'access revoked'));
      await act(async () => improvementUpdates.invalidate());
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(screen.queryByText('policy-v1')).toBeNull();
      expect(screen.getByRole('alert').textContent).toContain('access revoked');
    },
  );

  it.each([
    ['ru', 'Политика сохранена; обновление не удалось'],
    ['es', 'Política guardada; no se pudo actualizar'],
    ['zh', '策略已保存；刷新失败'],
  ])(
    'localizes confirmed-save refresh errors in %s without translating details',
    async (language, prefix) => {
      await i18n.changeLanguage(language);
      const client = api();
      client.improvementSettingsSet = vi
        .fn()
        .mockRejectedValue(new ImprovementSettingsRefreshError('backend detail\nsecond line'));
      try {
        render(<ImprovementSettings api={client} scope="global" repository={null} />);
        await screen.findByRole('checkbox');
        fireEvent.click(screen.getAllByRole('button').at(-1)!);
        const alert = await screen.findByRole('alert');
        expect(alert.textContent).toBe(`${prefix}: backend detail\nsecond line`);
        expect(alert.className).toContain('whitespace-pre-wrap');
      } finally {
        await act(async () => {
          await i18n.changeLanguage('en');
        });
      }
    },
  );

  it('offers every supported runtime, including a saved codex selection', async () => {
    const client = api();
    client.improvementSettingsGet = vi.fn(async () => ({
      ...view(),
      raw: { agent: 'codex' as const },
    }));
    render(<ImprovementSettings api={client} scope="global" repository={null} />);
    const selector = await screen.findByLabelText('Agent');
    expect((selector as HTMLSelectElement).value).toBe('codex');
    expect(Array.from((selector as HTMLSelectElement).options, (option) => option.value)).toEqual([
      '',
      'claude',
      'opencode',
      'agy',
      'codex',
      'kilo',
      'cline',
      'copilot',
      'pi',
    ]);
  });

  it('maps a real HTTP patch validation error to its accessible field', async () => {
    const fetch = vi.fn(async (_path: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Response(JSON.stringify({ error: 'must be >= 2\npatch.min_roots' }), {
            status: 400,
          })
        : new Response(JSON.stringify(view())),
    );
    vi.stubGlobal('fetch', fetch);
    try {
      render(<ImprovementSettings api={improvementsApi()} scope="global" repository={null} />);
      const roots = await screen.findByLabelText('Independent roots required');
      fireEvent.change(roots, { target: { value: '1' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(roots.getAttribute('aria-invalid')).toBe('true'));
      expect(roots.getAttribute('aria-describedby')).toContain('policy-error-min_roots');
      const fieldError = document.getElementById('policy-error-min_roots');
      expect(fieldError?.textContent).toBe('must be >= 2\npatch.min_roots');
      expect(fieldError?.className).toContain('whitespace-pre-wrap');
      expect(screen.getAllByRole('alert')[0]!.textContent).toBe('must be >= 2\npatch.min_roots');
      expect(screen.getAllByRole('alert')[0]!.className).toContain('whitespace-pre-wrap');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('applies a slow read before starting one coalesced polling rerun', async () => {
    vi.useFakeTimers();
    const client = api();
    const pending = Promise.withResolvers<ImprovementSettingsView>();
    client.improvementSettingsGet = vi.fn(() => pending.promise);
    const rendered = render(<ImprovementSettings api={client} scope="global" repository={null} />);
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(11_000);
      });
      expect(client.improvementSettingsGet).toHaveBeenCalledTimes(1);
      await act(async () => pending.resolve(view()));
      expect(screen.getByRole('checkbox')).toBeTruthy();
      expect(client.improvementSettingsGet).toHaveBeenCalledTimes(2);
    } finally {
      rendered.unmount();
      vi.useRealTimers();
    }
  });

  it('clears recovered read errors but keeps an unresolved write error on refresh', async () => {
    const client = api();
    client.improvementSettingsGet = vi
      .fn()
      .mockRejectedValueOnce(new Error('read unavailable'))
      .mockResolvedValue(view());
    render(<ImprovementSettings api={client} scope="global" repository={null} />);
    await screen.findByText('Error: read unavailable');
    await act(async () => improvementUpdates.invalidate());
    await screen.findByRole('checkbox');
    expect(screen.queryByText('Error: read unavailable')).toBeNull();
    client.improvementSettingsSet = vi.fn().mockRejectedValue(new Error('write conflict'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('write conflict');
    await act(async () => improvementUpdates.invalidate());
    expect(screen.getByText('write conflict')).toBeTruthy();
  });

  it('does not let an unmounted save clear a different form dirty state', async () => {
    const client = api();
    const pending = Promise.withResolvers<ImprovementSettingsView>();
    client.improvementSettingsSet = vi.fn(() => pending.promise);
    const onDirty = vi.fn();
    const old = render(
      <ImprovementSettings api={client} scope="global" repository={null} onDirty={onDirty} />,
    );
    await screen.findByRole('checkbox');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    old.unmount();
    render(
      <ImprovementSettings api={client} scope="project" repository="/other" onDirty={onDirty} />,
    );
    fireEvent.click(await screen.findByRole('checkbox'));
    onDirty.mockClear();
    await act(async () => pending.resolve(view()));
    expect(onDirty).not.toHaveBeenCalledWith(false);
  });

  it('retries only a read after the PUT succeeded but its refresh failed', async () => {
    const client = api();
    client.improvementSettingsSet = vi
      .fn()
      .mockRejectedValue(new ImprovementSettingsRefreshError('offline'));
    render(<ImprovementSettings api={client} scope="global" repository={null} />);
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Policy saved; refresh failed: offline');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved');
    expect(client.improvementSettingsSet).toHaveBeenCalledTimes(1);
    expect(client.improvementSettingsGet).toHaveBeenCalledTimes(3);
  });
  it('preserves draft and original write revision after a foreign live edit', async () => {
    const client = api();
    render(<ImprovementSettings api={client} scope="global" repository={null} />);
    await screen.findByRole('checkbox');
    fireEvent.change(screen.getByLabelText('Cooldown'), { target: { value: '900' } });
    client.improvementSettingsGet = vi.fn(async () => ({
      ...view(),
      revision: 'foreign-v2',
      raw: { cooldown: 3 },
    }));
    await act(async () => improvementUpdates.invalidate());
    expect((screen.getByLabelText('Cooldown') as HTMLInputElement).value).toBe('900');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(client.improvementSettingsSet).toHaveBeenCalledWith(
        { level: 'global' },
        { cooldown: 900 },
        'file-v1',
        undefined,
        expect.any(Function),
      ),
    );
  });

  it('rereads every ten seconds when no daemon event arrives', async () => {
    vi.useFakeTimers();
    const client = api();
    const rendered = render(<ImprovementSettings api={client} scope="global" repository={null} />);
    try {
      await act(async () => {});
      expect(client.improvementSettingsGet).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(client.improvementSettingsGet).toHaveBeenCalledTimes(2);
    } finally {
      rendered.unmount();
      vi.useRealTimers();
    }
  });

  it('shows authoritative global exhaustion, unknown measurements, threshold and next opportunity', async () => {
    const client = api();
    const nextAt = Date.UTC(2026, 11, 7);
    client.improvementSettingsGet = vi.fn(async () => ({
      ...view(),
      reason: {
        code: 'insufficient_roots',
        message: 'Independent roots: 1 / 2',
        scope: 'project' as const,
      },
      quotas: [
        {
          stage: 'probes' as const,
          scope: 'global' as const,
          unit: 'slots' as const,
          window: '24h' as const,
          limit: 24,
          reserved: 2,
          measured: null,
          remaining: 0,
          nextAt,
          reason: 'window_limit',
        },
        {
          stage: 'probes' as const,
          scope: 'project' as const,
          unit: 'slots' as const,
          window: '24h' as const,
          limit: 12,
          reserved: 0,
          measured: 2,
          remaining: 10,
          nextAt: null,
          reason: null,
        },
      ],
    }));
    render(<ImprovementSettings api={client} scope="project" repository="/repo" />);
    expect(await screen.findByText('Limiting scope (exhausted): global')).toBeTruthy();
    expect(screen.getByText(/Independent roots: 1 \/ 2/)).toBeTruthy();
    expect(screen.getAllByText('Unknown').length).toBeGreaterThan(0);
    expect(document.querySelector('time')?.dateTime).toBe(new Date(nextAt).toISOString());
    expect(screen.getByText('10')).toBeTruthy();
  });

  it.each(['off', 'proposals', 'automatic_probes'] as const)(
    'saves explicit %s only at the selected level',
    async (mode) => {
      const client = api();
      render(<ImprovementSettings api={client} scope="project" repository="/repo" />);
      fireEvent.click(await screen.findByRole('checkbox'));
      fireEvent.change(screen.getByLabelText('Mode'), { target: { value: mode } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(client.improvementSettingsSet).toHaveBeenCalledWith(
          { level: 'project', repository: '/repo' },
          { mode },
          'file-v1',
          undefined,
          expect.any(Function),
        ),
      );
    },
  );

  it('patches all named stage/probe controls and selection without materializing inherited mode', async () => {
    const client = api();
    render(<ImprovementSettings api={client} scope="global" repository={null} />);
    await screen.findByRole('checkbox');
    const edit = (path: string, value: string) =>
      fireEvent.change(document.getElementById(`policy-${path}`)!, { target: { value } });
    const fields = Object.keys(budget);
    for (const stage of ['analysis', 'generation'])
      for (const field of fields) edit(`${stage}.${field}`, '7');
    for (const field of ['per_root', 'per_experiment', 'per_window', 'concurrency'])
      edit(`probes.${field}`, '2');
    for (const field of ['history_window', 'min_roots', 'analysis_period', 'cooldown'])
      edit(field, '9');
    edit('agent', 'opencode');
    edit('provider', 'openai');
    edit('model', 'test-model');
    edit('projects', '/repo, /other');
    edit('pipelines', 'implement');
    edit('changes', 'additional_prompt, skill_reference');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(client.improvementSettingsSet).toHaveBeenCalledWith(
        { level: 'global' },
        {
          analysis: Object.fromEntries(fields.map((field) => [field, 7])),
          generation: Object.fromEntries(fields.map((field) => [field, 7])),
          probes: { per_root: 2, per_experiment: 2, per_window: 2, concurrency: 2 },
          history_window: 9,
          min_roots: 9,
          analysis_period: 9,
          cooldown: 9,
          agent: 'opencode',
          provider: 'openai',
          model: 'test-model',
          projects: ['/repo', '/other'],
          pipelines: ['implement'],
          changes: ['additional_prompt', 'skill_reference'],
        },
        'file-v1',
        undefined,
        expect.any(Function),
      ),
    );
  });

  it('removes overrides explicitly without sending an inherited consent or nested budget', async () => {
    const client = api();
    client.improvementSettingsGet = vi.fn(async () => ({
      ...view(),
      raw: { mode: 'proposals' as const, analysis: { cost: 3 } },
    }));
    render(<ImprovementSettings api={client} scope="project" repository="/repo" />);
    await screen.findByRole('checkbox');
    fireEvent.click(screen.getByRole('button', { name: 'Return to inheritance: mode' }));
    fireEvent.click(screen.getByText('Analysis', { selector: 'summary span' }));
    fireEvent.click(screen.getByRole('button', { name: 'Return to inheritance: analysis.cost' }));
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(client.improvementSettingsSet).toHaveBeenCalledWith(
        { level: 'project', repository: '/repo' },
        {},
        'file-v1',
        ['mode', 'analysis.cost'],
        expect.any(Function),
      ),
    );
  });

  it('marks backend errors at the field and preserves the draft until explicit reload', async () => {
    const client = api();
    client.improvementSettingsSet = vi.fn(async () => {
      throw new Error('swarm.improvements.min_roots: must be >= 2');
    });
    render(<ImprovementSettings api={client} scope="global" repository={null} />);
    const roots = await screen.findByLabelText('Independent roots required');
    fireEvent.change(roots, { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(roots.getAttribute('aria-invalid')).toBe('true'));
    expect((roots as HTMLInputElement).value).toBe('1');
    expect(screen.queryByText('Saved')).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Reload confirmed policy (discard draft)' }),
    );
    await waitFor(() =>
      expect((screen.getByLabelText('Independent roots required') as HTMLInputElement).value).toBe(
        '',
      ),
    );
  });

  it('refreshes confirmed clean policy on invalidation without overwriting unsaved fields', async () => {
    const client = api();
    render(<ImprovementSettings api={client} scope="global" repository={null} />);
    await screen.findByRole('checkbox');
    client.improvementSettingsGet = vi.fn(async () => ({
      ...view(),
      raw: { cooldown: 120 },
      revision: 'live-v2',
    }));
    await act(async () => improvementUpdates.invalidate());
    await waitFor(() =>
      expect((screen.getByLabelText('Cooldown') as HTMLInputElement).value).toBe('120'),
    );
    fireEvent.change(screen.getByLabelText('Cooldown'), { target: { value: '900' } });
    await act(async () => improvementUpdates.invalidate());
    expect((screen.getByLabelText('Cooldown') as HTMLInputElement).value).toBe('900');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(client.improvementSettingsSet).toHaveBeenCalledWith(
        { level: 'global' },
        { cooldown: 900 },
        'live-v2',
        undefined,
        expect.any(Function),
      ),
    );
  });

  it('requires explicit project consent and shows both levels, effective policy, origin and reason', async () => {
    const client = api();
    render(<ImprovementSettings api={client} scope="project" repository="/repo" />);
    const checkbox = await screen.findByRole('checkbox');
    expect((checkbox as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Mode') as HTMLSelectElement).disabled).toBe(true);
    expect(screen.getByText('Project policy')).toBeTruthy();
    expect(screen.getAllByText(/Effective policy:/).length).toBeGreaterThan(1);
    expect(screen.getAllByText(/Value origins:/).length).toBeGreaterThan(1);
    expect(screen.getByText('policy-v1')).toBeTruthy();
    fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText('Mode'), { target: { value: 'automatic_probes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(client.improvementSettingsSet).toHaveBeenCalledWith(
        { level: 'project', repository: '/repo' },
        { mode: 'automatic_probes' },
        'file-v1',
        undefined,
        expect.any(Function),
      ),
    );
    expect(await screen.findByText('Saved')).toBeTruthy();
  });

  it('writes only the global level and can disable it explicitly', async () => {
    const client = api();
    client.improvementSettingsGet = vi.fn(async () => ({
      ...view(),
      raw: { mode: 'automatic_probes' as const },
    }));
    render(<ImprovementSettings api={client} scope="global" repository="/repo" />);
    expect(((await screen.findByRole('checkbox')) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(screen.getByLabelText('Mode'), { target: { value: 'off' } });
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(client.improvementSettingsSet).toHaveBeenCalledWith(
        { level: 'global' },
        { mode: 'off' },
        'file-v1',
        undefined,
        expect.any(Function),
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

  it('rejects a blank numeric control next to the field without losing input', async () => {
    const client = api();
    render(<ImprovementSettings api={client} scope="project" repository="/repo" />);
    const fields = await screen.findByLabelText('Cooldown');
    fireEvent.change(fields, { target: { value: '12' } });
    fireEvent.change(fields, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fields.getAttribute('aria-invalid')).toBe('true'));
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
      const fields = await screen.findByLabelText('Cooldown');
      fireEvent.change(fields, { target: { value: '900' } });
      onDirty.mockClear();
      await act(async () => {
        if (outcome === 'success')
          pending.resolve({ ...view(), raw: { mode: 'automatic_probes' } });
        else pending.reject(new Error('old project failure'));
      });
      expect((screen.getByLabelText('Cooldown') as HTMLInputElement).value).toBe('900');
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
