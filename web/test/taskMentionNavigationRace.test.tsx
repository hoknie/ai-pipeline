// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useTaskMentions } from '../src/app/state/useTaskMentions.ts';
import type { useRepositoryActions } from '../src/app/state/useRepositoryActions.ts';
import type { PanelData } from '../src/app/state/usePanelData.ts';
import { parseRoute } from '../src/shared/lib/nav/route.ts';
import type { TaskReference } from '../src/shared/lib/markdown/mentions/types.ts';

const target: TaskReference = {
  key: 'AIP-1',
  id: 'one',
  repository: '/repo',
  ref: 'item',
  title: 'One',
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function setup() {
  const pending: ((response: unknown) => void)[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(
      () =>
        new Promise((resolve) => {
          pending.push(resolve);
        }),
    ),
  );
  const openProject = vi.fn().mockResolvedValue(true);
  const actions = { openProject } as unknown as ReturnType<typeof useRepositoryActions>;
  const panel = {
    route: parseRoute('#queue'),
    state: {},
    chrome: { newTask: { open: true, setOpen: vi.fn() } },
  } as unknown as PanelData;
  const hook = renderHook(({ panel }) => useTaskMentions(panel, actions), {
    initialProps: { panel },
  });
  const finish = async (index: number, ref: TaskReference) => {
    await act(async () => {
      pending[index]!({ ok: true, json: async () => ({ refs: [ref] }) });
    });
  };
  return { ...hook, panel, openProject, finish };
}
describe('mention navigation lifetime', () => {
  it('honors the last activation even when an earlier lookup responds last', async () => {
    const context = setup();
    const second = { ...target, key: 'AIP-2', id: 'two' };
    act(() => {
      context.result.current.navigate(target);
      context.result.current.navigate(second);
    });
    await context.finish(1, second);
    await context.finish(0, target);
    expect(context.openProject).toHaveBeenCalledTimes(1);
    expect(context.openProject.mock.calls[0]?.[1].run).toBe('two');
  });
  it('ignores a pending activation after its source dialog closes', async () => {
    const context = setup();
    act(() => context.result.current.navigate(target));
    context.rerender({
      panel: {
        ...context.panel,
        chrome: {
          ...context.panel.chrome,
          newTask: { ...context.panel.chrome.newTask, open: false },
        },
      },
    });
    await context.finish(0, target);
    expect(context.openProject).not.toHaveBeenCalled();
  });
  it('ignores a pending activation after unmount', async () => {
    const context = setup();
    act(() => context.result.current.navigate(target));
    context.unmount();
    await context.finish(0, target);
    expect(context.openProject).not.toHaveBeenCalled();
  });
});
