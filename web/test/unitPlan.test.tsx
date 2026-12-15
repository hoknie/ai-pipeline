// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render as renderApp } from '@testing-library/react';
import { App } from '../src/app/App.tsx';
import { UnitPlan } from '../src/features/runs/group/screen/UnitPlan.tsx';
import type { GroupView } from '../src/shared/api/types.ts';
import { FakeSocket, fakeApi, groupRow, groupView, openFake, runView } from './fixtures.ts';
import { act, cleanup, render, screen, within } from './render.tsx';

afterEach(() => {
  cleanup();
  window.location.hash = '';
  window.localStorage.clear();
  vi.restoreAllMocks();
});

function plan(): NonNullable<GroupView['unitPlan']> {
  return {
    stepId: 'code',
    state: 'ready',
    revision: 'p1',
    cursor: 1,
    units: [
      {
        unitId: 'first',
        goal: 'Implement parser',
        criteria: ['Parser passes'],
        status: 'accepted',
      },
      {
        unitId: 'second',
        goal: 'Implement renderer',
        criteria: ['Renderer passes'],
        status: 'checking',
      },
      {
        unitId: 'third',
        goal: 'Implement delivery',
        criteria: ['Delivery passes'],
        status: 'blocked',
        reason: 'Target check failed',
      },
    ],
  };
}

describe('selected group sequential plan', () => {
  it('has no legacy/off block and scopes the plan to the managed selected step', () => {
    const { rerender } = render(<UnitPlan view={groupView()} />);
    expect(screen.queryByRole('region', { name: 'Implementation plan' })).toBeNull();
    rerender(<UnitPlan view={groupView({ unitPlan: plan() })} step="review" />);
    expect(screen.queryByRole('region', { name: 'Implementation plan' })).toBeNull();
    rerender(<UnitPlan view={groupView({ unitPlan: plan() })} step="code" />);
    expect(screen.getByRole('region', { name: 'Implementation plan' })).toBeTruthy();
  });

  it('shows explicit waiting without forms or actions', () => {
    render(
      <UnitPlan
        view={groupView({ unitPlan: { stepId: 'code', state: 'waiting', cursor: 0, units: [] } })}
      />,
    );
    const block = screen.getByRole('region', { name: 'Implementation plan' });
    expect(block.textContent).toContain('Waiting for a structured plan');
    expect(within(block).queryByRole('button')).toBeNull();
    expect(within(block).queryByRole('textbox')).toBeNull();
  });

  it('shows unit goals, criteria, statuses and blocked reason with a narrow stacked layout', () => {
    render(<UnitPlan view={groupView({ unitPlan: plan() })} />);
    const block = screen.getByRole('region', { name: 'Implementation plan' });
    for (const text of [
      'Implement parser',
      'Parser passes',
      'Accepted',
      'Checking',
      'Blocked',
      'Target check failed',
    ]) {
      expect(within(block).getByText(text)).toBeTruthy();
    }
    const current = block.querySelector('[aria-current="step"]')!;
    expect(current.textContent).toContain('Implement renderer');
    expect(current.firstElementChild?.className).toContain('flex-col');
    expect(current.firstElementChild?.className).toContain('sm:flex-row');
    expect(within(block).queryByRole('button')).toBeNull();
  });

  it('places the plan in the existing direct group route without issuing mutations', async () => {
    window.location.hash = '#runs/run1/login';
    const api = fakeApi({ group: vi.fn(async () => groupView({ unitPlan: plan() })) });
    renderApp(<App api={api} openStream={openFake} />);
    act(() =>
      FakeSocket.last!.send({
        event: 'snapshot',
        seq: 1,
        runs: [runView({ groups: [groupRow()] })],
      }),
    );
    const block = await screen.findByRole('region', { name: 'Implementation plan' });
    expect(
      within(screen.getByRole('region', { name: 'group Sign-in' })).getByRole('region', {
        name: 'Implementation plan',
      }),
    ).toBe(block);
    expect(window.location.hash).toBe('#runs/run1/login');
    expect(api.retry).not.toHaveBeenCalled();
    expect(api.answer).not.toHaveBeenCalled();
  });

  it.each(['', '/review', '/code'])(
    'scopes the plan to the selected attempt on %s',
    async (suffix) => {
      window.location.hash = `#runs/run1/login${suffix}`;
      const code = groupView().attempts[0]!;
      const api = fakeApi({
        group: vi.fn(async () =>
          groupView({
            unitPlan: plan(),
            attempts: [
              { ...code, status: 'completed' },
              { ...code, seq: 2, stepId: 'review', stepName: 'Reviewer' },
            ],
          }),
        ),
      });
      renderApp(<App api={api} openStream={openFake} />);
      act(() =>
        FakeSocket.last!.send({
          event: 'snapshot',
          seq: 1,
          runs: [runView({ groups: [groupRow({ step: 'review', stepName: 'Reviewer' })] })],
        }),
      );
      await screen.findByRole('tab', { name: 'Log' });
      if (suffix === '/code') {
        expect(screen.getByRole('region', { name: 'Implementation plan' })).toBeTruthy();
      } else {
        expect(screen.queryByRole('region', { name: 'Implementation plan' })).toBeNull();
      }
      expect(window.location.hash).toBe(`#runs/run1/login${suffix}`);
    },
  );

  it.each(['', '/code'])('preserves waiting before the first attempt on %s', async (suffix) => {
    window.location.hash = `#runs/run1/login${suffix}`;
    const api = fakeApi({
      group: vi.fn(async () =>
        groupView({
          unitPlan: { stepId: 'code', state: 'waiting', cursor: 0, units: [] },
          attempts: [],
          log: null,
        }),
      ),
    });
    renderApp(<App api={api} openStream={openFake} />);
    act(() =>
      FakeSocket.last!.send({
        event: 'snapshot',
        seq: 1,
        runs: [runView({ groups: [groupRow()] })],
      }),
    );
    const block = await screen.findByRole('region', { name: 'Implementation plan' });
    expect(within(block).getByText('Waiting for a structured plan')).toBeTruthy();
    expect(within(block).queryByRole('button')).toBeNull();
    expect(within(block).queryByRole('textbox')).toBeNull();
  });
});
