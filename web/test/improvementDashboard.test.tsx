// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from './render.tsx';
import { improvementUpdates } from '../src/shared/api/live/improvements.ts';
import { ImprovementsPage } from '../src/features/improvements/index.ts';
import { improvementsRoute } from '../src/shared/lib/nav/improvementsRoute.ts';
import { fakeApi } from './fixtures.ts';
import type {
  ImprovementDetailView,
  ImprovementListView,
} from '../../src/presentation/ipc/contract/index.ts';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const usage = {
  reserved: 2,
  reservedTokens: 50,
  measured: null,
  measuredTokens: 17,
  unknown: 1,
  unknownTokens: 0,
};
const resources = { reservations: [], usage: { analysis: usage, generation: usage } };
const state: ImprovementDetailView['state'] = {
  repository: '/repo',
  pipeline: 'feature',
  id: 'i',
  rev: 3,
  policyRevision: 'r',
  stage: 'insufficient',
  entities: [],
  createdAt: 1,
  updatedAt: 2,
};
const detail: ImprovementDetailView = {
  state,
  history: [],
  resources,
  research: {
    evidence: ['source-run'],
    diff: '-old\n+new',
    baseline: { id: 'base', digest: 'aaa' },
    candidate: { id: 'new', digest: 'bbb' },
    comparison: {
      status: 'ready',
      reason: 'Too few decided pairs',
      winner: null,
      baseline: 'base',
      candidate: 'new',
      wins: 2,
      losses: 1,
      ties: 1,
      unknown: 1,
      pValue: 1,
      significant: false,
      sameInput: true,
      minimumPairs: 6,
      significanceLevel: 0.05,
      pairs: [{ repetition: 1, baselineRunId: 'b1', candidateRunId: null, outcome: 'unknown' }],
    },
    actions: { pause: false, cancel: false, accept: false, reject: false, reason: 'insufficient' },
  },
};
const page: ImprovementListView = {
  items: [{ ...state, resources }],
  summary: {
    problems: 32,
    hypotheses: 12,
    experiments: 8,
    awaitingDecision: 3,
    accepted: 2,
    rejected: 1,
  },
  total: 32,
  limit: 25,
  offset: 0,
};

describe('improvements dashboard', () => {
  it.each(['pause', 'conflict retry'])(
    'requires a new snapshot after %s despite a background read',
    async (kind) => {
      const active = {
        ...detail,
        research: { ...detail.research, actions: { ...detail.research.actions, pause: true } },
      };
      const responses: Array<(value: ImprovementDetailView) => void> = [];
      const api = fakeApi({
        improvementShow: vi
          .fn()
          .mockResolvedValueOnce(active)
          .mockImplementation(
            () => new Promise<ImprovementDetailView>((resolve) => responses.push(resolve)),
          ),
        improvementPause:
          kind === 'pause'
            ? vi.fn(async () => active)
            : vi.fn(async () => {
                throw new Error('409 stale revision');
              }),
      });
      render(
        <ImprovementsPage
          api={api}
          repository="/repo"
          route={improvementsRoute({ project: '/repo' }, 'i')}
          onRoute={vi.fn()}
        />,
      );
      const pause = await screen.findByRole('button', { name: 'Pause research' });
      await act(async () => improvementUpdates.invalidate());
      expect(responses).toHaveLength(1);
      fireEvent.click(pause);
      await waitFor(() => expect(api.improvementPause).toHaveBeenCalledTimes(1));
      if (kind === 'conflict retry') {
        await act(async () => {});
        fireEvent.click(
          within(screen.getByRole('article', { name: 'i' })).getByRole('button', { name: 'Retry' }),
        );
      }
      await act(async () => responses[0]!(active));
      expect(responses).toHaveLength(2);
      if (kind === 'pause') expect((pause as HTMLButtonElement).disabled).toBe(true);
      else expect(screen.getByText('409 stale revision')).toBeDefined();
      await act(async () =>
        responses[1]!({
          ...active,
          state: { ...state, rev: 4, stage: 'paused' },
          research: { ...active.research, actions: { ...active.research.actions, pause: false } },
        }),
      );
      await screen.findByText('Paused · Revision 4');
      expect(screen.queryByText('409 stale revision')).toBeNull();
    },
  );
  it('shows daemon funnel totals and sends combined filters with pagination', async () => {
    const api = fakeApi({ improvementList: vi.fn(async () => page) });
    const onRoute = vi.fn();
    render(
      <ImprovementsPage
        api={api}
        repository="/repo"
        repositories={['/repo', '/other']}
        route={improvementsRoute({
          project: '/repo',
          pipeline: 'feature',
          status: 'insufficient',
          period: '7d',
          sourceRun: 'source-run',
        })}
        onRoute={onRoute}
      />,
    );
    await screen.findByRole('link', { name: 'i' });
    expect(api.improvementList).toHaveBeenCalledWith(
      expect.objectContaining({
        repository: '/repo',
        pipeline: 'feature',
        stage: 'insufficient',
        sourceRunId: 'source-run',
        updatedFrom: expect.any(Number),
        limit: 25,
        offset: 0,
      }),
    );
    expect(screen.getByText('32')).toBeDefined();
    expect(screen.getByRole('link', { name: 'i' }).getAttribute('href')).toContain(
      'sourceRun=source-run',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(onRoute).toHaveBeenCalledWith(
      expect.objectContaining({ offset: 25, pipeline: 'feature', status: 'insufficient' }),
    );
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: '/other' } });
    expect(onRoute).toHaveBeenLastCalledWith(
      expect.objectContaining({ project: '/other', offset: 0, sourceRun: null, sourceTask: null }),
    );
  });
  it('opens deep-linked evidence and explains unknown and insufficient signal without acceptance', async () => {
    const api = fakeApi({ improvementShow: vi.fn(async () => detail) });
    render(
      <ImprovementsPage
        api={api}
        repository="/repo"
        route={improvementsRoute({ project: '/repo', period: 'all' }, 'i')}
        onRoute={vi.fn()}
      />,
    );
    await screen.findByText('Too few decided pairs', { exact: false });
    expect(api.improvementShow).toHaveBeenCalledWith('/repo', 'i');
    expect(screen.getByRole('link', { name: 'Source task source-run' }).getAttribute('href')).toBe(
      '#runs/source-run',
    );
    expect(screen.getByText(/not code quality or real delivery/)).toBeDefined();
    expect(screen.getAllByText('unknown').length).toBeGreaterThan(1);
    expect(screen.getByText('Acceptance is unavailable: insufficient')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to selection' }).getAttribute('href')).toContain(
      'period=all',
    );
  });
  it('keeps errors visible and rereads a confirmed paused state after the command', async () => {
    const paused = {
      ...detail,
      state: { ...state, stage: 'paused' as const, rev: 4 },
      research: { ...detail.research, actions: { ...detail.research.actions, pause: false } },
    };
    const api = fakeApi({
      improvementShow: vi
        .fn()
        .mockResolvedValueOnce({
          ...detail,
          research: { ...detail.research, actions: { ...detail.research.actions, pause: true } },
        })
        .mockResolvedValue(paused),
      improvementPause: vi.fn(async () => paused),
    });
    render(
      <ImprovementsPage
        api={api}
        repository="/repo"
        route={improvementsRoute({ project: '/repo' }, 'i')}
        onRoute={vi.fn()}
      />,
    );
    const pause = await screen.findByRole('button', { name: 'Pause research' });
    pause.focus();
    fireEvent.click(pause);
    await waitFor(() => expect(api.improvementPause).toHaveBeenCalledWith('/repo', 'i', 3));
    await waitFor(() => expect(api.improvementShow).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Paused · Revision 4')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Pause research' })).toBeNull();
    await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('status'));
  });
});
