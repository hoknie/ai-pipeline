// @vitest-environment jsdom
import { useState } from 'react';
import i18next from 'i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from './render.tsx';
import { fakeApi, FakeSocket, openFake } from './fixtures.ts';
import { ImprovementsPage } from '../src/features/improvements/index.ts';
import { useRuns } from '../src/shared/api/runs/useRuns.ts';
import { LANGUAGES } from '../src/shared/i18n/index.ts';
import { improvementsRoute } from '../src/shared/lib/nav/improvementsRoute.ts';
import type {
  DecisionPreview,
  DecisionReceipt,
  ImprovementDetailView,
  ImprovementListView,
  ImprovementSettingsView,
} from '../../src/presentation/ipc/contract/index.ts';
import type { Api } from '../src/shared/api/api.ts';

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
  evidence: ['source-run'],
  comparisonRef: 'comparison:1',
};
const receipt: DecisionReceipt = {
  authorizedActions: { rollback: true, reset: false },
  id: 'saved-decision',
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
const usage = {
  reserved: 0,
  reservedTokens: 0,
  measured: null,
  measuredTokens: null,
  unknown: 0,
  unknownTokens: 0,
};
const detail: ImprovementDetailView = {
  state: {
    repository: '/repo',
    pipeline: 'feature',
    id: 'i',
    rev: 3,
    policyRevision: 'r',
    stage: 'candidate',
    entities: [],
    createdAt: 1,
    updatedAt: 2,
  },
  history: [],
  resources: { reservations: [], usage: { analysis: usage, generation: usage } },
  research: {
    evidence: ['source-run'],
    diff: '-old\n+new',
    baseline: null,
    candidate: null,
    comparison: null,
    actions: { pause: true, cancel: true, accept: false, reject: false, reason: 'insufficient' },
  },
};
const page: ImprovementListView = {
  items: [{ ...detail.state, resources: detail.resources }],
  summary: {
    problems: 1,
    hypotheses: 0,
    experiments: 0,
    awaitingDecision: 0,
    accepted: 0,
    rejected: 0,
  },
  total: 1,
  limit: 25,
  offset: 0,
};
function policy(): ImprovementSettingsView {
  const budget = {
    cost: 0,
    tokens: 0,
    per_attempt_cost: 0,
    per_attempt_tokens: 0,
    attempts: 1,
    timeout: 60,
    concurrency: 1,
  };
  return {
    raw: {},
    global: {},
    project: {},
    revision: 'file-v1',
    origins: {},
    reason: null,
    effective: {
      mode: 'off',
      scope: { level: 'project', repository: '/repo' },
      revision: 'policy-v1',
      origins: {},
      unavailableReason: null,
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
function api() {
  return fakeApi({
    improvementSettingsGet: vi.fn(async () => policy()),
    improvementList: vi.fn(async () => page),
    improvementShow: vi.fn(async () => detail),
  });
}

describe('improvements dashboard recovery', () => {
  it('opens settings for the filtered project while keeping quota details out of the history', async () => {
    const client = api();
    const onOpenSettings = vi.fn();
    const text = i18next.getFixedT('en');
    render(
      <ImprovementsPage
        api={client}
        repository="/repo"
        repositories={['/repo', '/other']}
        route={improvementsRoute({ project: '/other' })}
        onRoute={vi.fn()}
        onOpenSettings={onOpenSettings}
      />,
    );
    const button = await screen.findByRole('button', { name: 'Project policy' });
    fireEvent.click(button);
    expect(onOpenSettings).toHaveBeenCalledWith('/other');
    expect(client.improvementSettingsGet).toHaveBeenCalledWith({
      level: 'project',
      repository: '/other',
    });
    const quotas = screen.getByText(text('improvements.resources'), { selector: 'summary' });
    expect(quotas.closest('details')?.open).toBe(false);
    fireEvent.click(quotas);
    expect(quotas.closest('details')?.open).toBe(true);
    expect(screen.getByRole('link', { name: 'i' })).toBeTruthy();
  });

  it.each(LANGUAGES)(
    'announces loading, error/retry, empty and off with saved decisions in $code',
    async ({ code }) => {
      await act(async () => {
        await i18next.changeLanguage(code);
      });
      const t = i18next.getFixedT(code);
      let fail!: (error: Error) => void;
      const client = api();
      client.improvementList = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              fail = reject;
            }),
        )
        .mockResolvedValue({ ...page, items: [], total: 0 });
      client.improvementShow = vi.fn(async (): Promise<ImprovementDetailView> => ({
        ...detail,
        state: {
          ...detail.state,
          stage: 'accepted',
          entities: [
            {
              kind: 'proposal',
              id: 'p',
              repository: '/repo',
              pipeline: 'feature',
              improvementId: 'i',
              rev: 1,
              policyRevision: 'r',
              sourceVersions: {},
              sourceRootIds: [],
              experimentId: 'experiment',
              comparisonRef: 'comparison:1',
              recommendation: 'positive',
            },
          ],
        },
      }));
      client.improvementDecisionHistory = vi.fn(async () => [receipt]);
      const view = render(
        <ImprovementsPage
          api={client}
          repository="/repo"
          route={improvementsRoute({ project: '/repo' })}
          onRoute={vi.fn()}
        />,
      );
      expect(screen.getByText(t('improvements.loading')).getAttribute('role')).toBe('status');
      await screen.findByText(t('improvements.off'));
      await act(async () => {
        fail(new Error('Daemon temporarily unavailable'));
      });
      expect((await screen.findByRole('alert')).textContent).toContain(
        'Daemon temporarily unavailable',
      );
      fireEvent.click(screen.getByRole('button', { name: t('improvements.retry') }));
      await screen.findByText(t('improvements.empty'));
      expect(client.improvementList).toHaveBeenCalledTimes(2);
      expect(screen.queryByText('Daemon temporarily unavailable')).toBeNull();
      expect(screen.getByText(t('improvements.off')).closest('[role="alert"]')).toBeNull();
      view.rerender(
        <ImprovementsPage
          api={client}
          repository="/repo"
          route={improvementsRoute({ project: '/repo' }, 'i')}
          onRoute={vi.fn()}
        />,
      );
      await screen.findByRole('button', { name: t('improvements.rollback') });
      expect(screen.getByText(t('improvements.off'))).toBeDefined();
      expect(screen.getByText(/saved-decision \/ digest/)).toBeDefined();
      expect(screen.queryByRole('button', { name: t('improvements.preview') })).toBeNull();
      expect(screen.getByText(t('improvements.off')).closest('[role="alert"]')).toBeNull();
    },
  );

  it.each(['pause', 'cancel'] as const)(
    'keeps the confirmed revision after a stale %s command until an explicit reread',
    async (kind) => {
      const client = api();
      client.improvementPause = vi.fn(async () => {
        throw new Error('Stale research revision');
      });
      client.improvementCancel = vi.fn(async () => {
        throw new Error('Stale research revision');
      });
      render(
        <ImprovementsPage
          api={client}
          repository="/repo"
          route={improvementsRoute({ project: '/repo' }, 'i')}
          onRoute={vi.fn()}
        />,
      );
      fireEvent.click(
        await screen.findByRole('button', {
          name: kind === 'pause' ? 'Pause research' : 'Cancel research',
        }),
      );
      expect((await screen.findByRole('alert')).textContent).toContain('Stale research revision');
      expect(screen.getByText('Candidate · Revision 3')).toBeDefined();
      expect(client.improvementShow).toHaveBeenCalledTimes(1);
      expect(
        kind === 'pause' ? client.improvementPause : client.improvementCancel,
      ).toHaveBeenCalledWith('/repo', 'i', 3);
      client.improvementShow = vi.fn(async (): Promise<ImprovementDetailView> => ({
        ...detail,
        state: { ...detail.state, rev: 4, stage: kind === 'pause' ? 'paused' : 'cancelled' },
        research: {
          ...detail.research,
          actions: { ...detail.research.actions, pause: false, cancel: false },
        },
      }));
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await screen.findByText(`${kind === 'pause' ? 'Paused' : 'Cancelled'} · Revision 4`);
      expect(screen.queryByText('Stale research revision')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Pause research' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Cancel research' })).toBeNull();
    },
  );

  it('rereads after live events and socket reconnect without losing filter focus or selection', async () => {
    const client = api();
    let current = page;
    client.improvementList = vi.fn(async () => current);
    function ConnectedDashboard({ api }: { api: Api }) {
      useRuns(api, openFake);
      const [route, setRoute] = useState(improvementsRoute({ project: '/repo' }));
      return <ImprovementsPage api={api} repository="/repo" route={route} onRoute={setRoute} />;
    }
    render(<ConnectedDashboard api={client} />);
    await screen.findByRole('link', { name: 'i' });
    const first = FakeSocket.last!;
    await act(async () => {
      first.open();
    });
    const input = screen.getByRole('textbox', { name: 'Pipeline' });
    input.focus();
    fireEvent.change(input, { target: { value: 'feature' } });
    await waitFor(() =>
      expect(client.improvementList).toHaveBeenLastCalledWith(
        expect.objectContaining({ pipeline: 'feature' }),
      ),
    );
    const before = vi.mocked(client.improvementList).mock.calls.length;
    current = { ...page, items: [{ ...page.items[0]!, id: 'after-live' }] };
    await act(async () => {
      first.send({ event: 'improvements' });
      first.send({ event: 'improvements' });
      first.send({ event: 'improvements' });
    });
    await screen.findByRole('link', { name: 'after-live' });
    expect(client.improvementList).toHaveBeenCalledTimes(before + 1);
    expect(document.activeElement).toBe(input);
    expect(input).toHaveProperty('value', 'feature');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      act(() => first.fail());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(FakeSocket.last).not.toBe(first);
    } finally {
      vi.useRealTimers();
    }
    current = { ...page, items: [{ ...page.items[0]!, id: 'after-reconnect' }] };
    await act(async () => {
      FakeSocket.last!.open();
    });
    await screen.findByRole('link', { name: 'after-reconnect' });
    expect(screen.getByRole('textbox', { name: 'Pipeline' })).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(input).toHaveProperty('value', 'feature');
    expect(client.improvementList).toHaveBeenLastCalledWith(
      expect.objectContaining({ repository: '/repo', pipeline: 'feature' }),
    );
  });
});
