// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from './render.tsx';
import { fakeApi } from './fixtures.ts';
import { ImprovementsPage } from '../src/features/improvements/index.ts';
import { improvementUpdates } from '../src/shared/api/live/improvements.ts';
import { improvementsRoute } from '../src/shared/lib/nav/improvementsRoute.ts';
import type {
  ImprovementDetailView,
  ImprovementListView,
} from '../../src/presentation/ipc/contract/index.ts';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const resources = {
  reservations: [],
  usage: {
    analysis: {
      reserved: 0,
      reservedTokens: 0,
      measured: null,
      measuredTokens: null,
      unknown: 0,
      unknownTokens: 0,
    },
    generation: {
      reserved: 0,
      reservedTokens: 0,
      measured: null,
      measuredTokens: null,
      unknown: 0,
      unknownTokens: 0,
    },
  },
};
const detail: ImprovementDetailView = {
  state: {
    repository: '/repo',
    pipeline: 'excluded-B',
    id: 'private',
    rev: 1,
    policyRevision: 'r',
    stage: 'candidate',
    entities: [],
    createdAt: 1,
    updatedAt: 2,
  },
  history: [],
  resources,
  research: {
    evidence: ['private-source'],
    diff: 'private diff',
    baseline: null,
    candidate: null,
    comparison: null,
    actions: { pause: true, cancel: true, accept: false, reject: false, reason: null },
  },
};
const page: ImprovementListView = {
  items: [{ ...detail.state, resources }],
  total: 1,
  offset: 0,
  limit: 25,
  summary: {
    problems: 1,
    hypotheses: 0,
    experiments: 0,
    awaitingDecision: 0,
    accepted: 0,
    rejected: 0,
  },
};

describe('research filters and protected refresh', () => {
  it('advances the period cutoff on every read, updating rows and totals', async () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 6);
    vi.setSystemTime(now);
    const updatedAt = now - 7 * 86400000 + 1;
    const api = fakeApi({
      improvementList: vi.fn(async (query) =>
        (query.updatedFrom ?? 0) <= updatedAt
          ? page
          : { ...page, items: [], total: 0, summary: { ...page.summary, problems: 0 } },
      ),
    });
    render(
      <ImprovementsPage
        api={api}
        repository="/repo"
        route={improvementsRoute({ project: '/repo', period: '7d' })}
        onRoute={vi.fn()}
      />,
    );
    await act(async () => {});
    expect(screen.getByRole('link', { name: 'private' })).toBeDefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(api.improvementList).toHaveBeenLastCalledWith(
      expect.objectContaining({ updatedFrom: now + 10000 - 7 * 86400000 }),
    );
    expect(screen.queryByRole('link', { name: 'private' })).toBeNull();
    const problems = screen.getByText('Problems').parentElement!;
    expect(problems.querySelector('dd')?.textContent).toBe('0');
  });
  it('shows source context, supports clearing it, and removes it when selecting another project', async () => {
    const api = fakeApi({ improvementList: vi.fn(async () => page) });
    const onRoute = vi.fn();
    render(
      <ImprovementsPage
        api={api}
        repository="/repo"
        repositories={['/repo', '/other']}
        route={improvementsRoute({ project: '/repo', sourceTask: 'task-A', sourceRun: 'run-A' })}
        onRoute={onRoute}
      />,
    );
    await screen.findByRole('link', { name: 'private' });
    expect(screen.getByText('Source filter: task-A')).toBeDefined();
    expect(screen.getByRole('link', { name: 'private' }).getAttribute('href')).toContain(
      'sourceTask=task-A',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clear source filter' }));
    expect(onRoute).toHaveBeenLastCalledWith(
      expect.objectContaining({ sourceTask: null, sourceRun: null, project: '/repo' }),
    );
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: '/other' } });
    expect(onRoute).toHaveBeenLastCalledWith(
      expect.objectContaining({ sourceTask: null, sourceRun: null, project: '/other' }),
    );
  });
  it('shows actual detector admission status and reason separately from the problem', async () => {
    const api = fakeApi({
      improvementList: vi.fn(async () => ({
        ...page,
        detection: [
          {
            repository: '/repo',
            pipeline: 'feature',
            step: 'code',
            patternKey: 'p',
            reason: 'repeated_failure',
            status: 'analysis_denied',
            analysisReason: 'global_budget_exhausted',
            sourceRootIds: [],
            evidenceRefs: [],
            used: 3,
            required: 3,
            cooldownUntil: 0,
          },
        ],
      })),
    });
    render(
      <ImprovementsPage
        api={api}
        repository="/repo"
        route={improvementsRoute({ project: '/repo' })}
        onRoute={vi.fn()}
      />,
    );
    expect(
      await screen.findByText(/repeated_failure.*3 \/ 3.*analysis_denied.*global_budget_exhausted/),
    ).toBeDefined();
  });
  it('reads policy for the detail pipeline, preserving selection context for Back', async () => {
    const api = fakeApi({ improvementShow: vi.fn(async () => detail) });
    render(
      <ImprovementsPage
        api={api}
        repository="/repo"
        route={improvementsRoute({ project: '/repo', sourceTask: 'task-A' }, 'private')}
        onRoute={vi.fn()}
      />,
    );
    await screen.findByText('private diff');
    expect(api.improvementSettingsGet).toHaveBeenCalledWith({
      level: 'project',
      repository: '/repo',
      pipeline: 'excluded-B',
    });
    expect(screen.getByRole('link', { name: 'Back to selection' }).getAttribute('href')).toContain(
      'sourceTask=task-A',
    );
  });
  it('removes evidence, diff and actions after access is revoked', async () => {
    const api = fakeApi({
      improvementShow: vi
        .fn()
        .mockResolvedValueOnce(detail)
        .mockRejectedValue(new Error('Improvement not found')),
    });
    render(
      <ImprovementsPage
        api={api}
        repository="/repo"
        route={improvementsRoute({ project: '/repo' }, 'private')}
        onRoute={vi.fn()}
      />,
    );
    await screen.findByText('private diff');
    expect(screen.getByRole('button', { name: 'Pause research' })).toBeDefined();
    await act(async () => improvementUpdates.invalidate());
    await screen.findByText('Improvement not found');
    expect(screen.queryByText('private diff')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Source task private-source' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pause research' })).toBeNull();
  });
});
