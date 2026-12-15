// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from './render.tsx';
import { fakeApi, queueItem, queueOf, runView } from './fixtures.ts';
import { RunHeader } from '../src/features/runs/header/RunHeader.tsx';
import QueuePage from '../src/features/queue/QueuePage.tsx';
import { parseRoute } from '../src/shared/lib/nav/route.ts';
import { improvementFiltersOf } from '../src/shared/lib/nav/improvementsRoute.ts';
import { ImprovementAvailabilityContext } from '../src/shared/lib/improvements/availability.tsx';
import type { ReactNode } from 'react';

afterEach(cleanup);

function Enabled({ children }: { children: ReactNode }) {
  return (
    <ImprovementAvailabilityContext.Provider value={{ status: 'enabled', retry: vi.fn() }}>
      {children}
    </ImprovementAvailabilityContext.Provider>
  );
}

it('links the source run to all of its improvements in its own project', () => {
  const run = runView({ id: 'source/run', repository: '/other/project' });
  render(
    <Enabled>
      <RunHeader run={run} api={fakeApi()} now={0} onError={vi.fn()} />
    </Enabled>,
  );
  const link = screen.getByRole('link', { name: 'Improvements' });
  const route = parseRoute(link.getAttribute('href')!);
  expect(route.view).toBe('improvements');
  expect(improvementFiltersOf(route)).toMatchObject({
    project: run.repository,
    pipeline: run.pipeline,
    sourceRun: run.id,
    period: 'all',
    offset: 0,
  });
});

it('links a waiting source task without scanning the loaded improvements', () => {
  const item = queueItem('source/task', 'Fix build', 1);
  const queue = queueOf({ repository: '/task/project', items: [item], runs: [] });
  render(
    <Enabled>
      <QueuePage
        api={fakeApi()}
        queue={queue}
        now={0}
        drafts={{}}
        onDraft={vi.fn()}
        onQueue={vi.fn()}
        onError={vi.fn()}
        onNewTask={vi.fn()}
      />
    </Enabled>,
  );
  const link = screen.getByRole('link', { name: 'Improvements' });
  expect(improvementFiltersOf(parseRoute(link.getAttribute('href')!))).toMatchObject({
    project: queue.repository,
    sourceTask: item.id,
    period: 'all',
    offset: 0,
  });
});

it.each(['loading', 'disabled', 'error'] as const)(
  'hides the source-run link while availability is %s',
  (status) => {
    render(
      <ImprovementAvailabilityContext.Provider value={{ status, retry: vi.fn() }}>
        <RunHeader run={runView()} api={fakeApi()} now={0} onError={vi.fn()} />
      </ImprovementAvailabilityContext.Provider>,
    );
    expect(screen.queryByRole('link', { name: 'Improvements' })).toBeNull();
  },
);
