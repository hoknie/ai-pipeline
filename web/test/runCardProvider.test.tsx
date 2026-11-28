// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { RunCard } from '../src/features/runs/list/RunCard.tsx';
import { runView } from './fixtures.ts';
import { cleanup, fireEvent, render } from './render.tsx';

afterEach(cleanup);

it('shows the pinned provider in the top row, updates it, and hides it when unpinned', () => {
  const onSelect = vi.fn();
  const run = runView({ provider: 'alpha', providerName: 'Alpha' });
  const card = (value: typeof run) => (
    <ul>
      <RunCard
        run={value}
        open={false}
        selectedGroup={null}
        now={0}
        scope="all"
        onSelect={onSelect}
      />
    </ul>
  );
  const { container, rerender } = render(card(run));
  const badge = container.querySelector('[data-provider="alpha"]')!;
  expect(badge.textContent).toBe('Alpha');
  expect(badge.className).toContain('bg-status-run-bg');
  expect(badge.parentElement).toBe(container.querySelector('button')!.firstElementChild);
  fireEvent.click(badge);
  expect(onSelect).toHaveBeenCalledWith(run.id, null);

  rerender(card({ ...run, provider: 'missing', providerName: null }));
  expect(container.querySelector('[data-provider="missing"]')?.textContent).toBe('@missing');
  rerender(card({ ...run, provider: null, providerName: null }));
  expect(container.querySelector('[data-provider]')).toBeNull();
});
