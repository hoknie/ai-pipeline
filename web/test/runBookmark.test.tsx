// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useRunNavigation } from '../src/features/runs/page/useRunNavigation.ts';

describe('narrow run bookmark', () => {
  it('opens an explicit source task without a group, but keeps automatic selection in the list', () => {
    const route = {
      view: 'runs' as const,
      run: null as string | null,
      group: null,
      step: null,
      tab: null,
    };
    const args = { route, onRoute: vi.fn(), wide: false, shown: [], run: null };
    const automatic = renderHook(({ route }) => useRunNavigation({ ...args, route }), {
      initialProps: { route },
    });
    automatic.rerender({ route: { ...route, run: 'source' } });
    expect(automatic.result.current.screen).toBe('list');
    automatic.unmount();
    const bookmark = renderHook(() =>
      useRunNavigation({ ...args, route: { ...route, run: 'source' } }),
    );
    expect(bookmark.result.current.screen).toBe('detail');
  });
});
