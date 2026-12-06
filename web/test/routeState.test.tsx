// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { act, cleanup, renderHook, waitFor } from './render.tsx';
import { useRouteState } from '../src/app/state/routeState.ts';

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

it('preserves confirmation and unrelated query parameters when initializing and changing routes', async () => {
  window.history.replaceState(null, '', '/?improvementConfirmation=opaque%2Bid&other=keep');
  const first = renderHook(useRouteState);
  expect(window.location.search).toBe('?improvementConfirmation=opaque%2Bid&other=keep');
  act(() => first.result.current.setRoute({ ...first.result.current.route, view: 'settings' }));
  await waitFor(() => expect(window.location.hash).toContain('settings'));
  expect(window.location.search).toBe('?improvementConfirmation=opaque%2Bid&other=keep');
  first.unmount();
  renderHook(useRouteState);
  expect(new URLSearchParams(window.location.search).get('improvementConfirmation')).toBe(
    'opaque+id',
  );
});
