// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Markdown } from '../src/shared/ui/layout/Markdown.tsx';
import * as mentionScanner from '../src/shared/lib/markdown/mentions/scanner.ts';
import {
  TaskDescriptionScope,
  TaskMentionsProvider,
} from '../src/shared/ui/forms/mentions/TaskMentions.tsx';
import { MarkdownField } from '../src/shared/ui/forms/MarkdownField.tsx';
import type {
  TaskReference,
  TaskMentionSupport,
} from '../src/shared/lib/markdown/mentions/types.ts';

const ref: TaskReference = {
  key: 'AIP-477',
  repository: '/other',
  id: 'item477',
  ref: 'item',
  title: '<Check> the queue',
};
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const pause = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(220);
  });
};

function description(text: string, support: TaskMentionSupport, enabled = true) {
  return (
    <TaskMentionsProvider support={support}>
      <Markdown text={text} mentions={enabled} />
    </TaskMentionsProvider>
  );
}

describe('description mention rendering', () => {
  it.each([
    'AIP-**477**',
    '**AIP**-*477*',
    '# AIP-**477**',
    'https://example.test/path  \nAIP-**477**',
  ])('enriches a formatting-split key exactly once: %s', async (raw) => {
    vi.useFakeTimers();
    const support = { resolve: vi.fn().mockResolvedValue([ref]), navigate: vi.fn() };
    const { container } = render(description(raw, support));
    await pause();
    expect(support.resolve).toHaveBeenCalledWith(['AIP-477']);
    expect(screen.getAllByRole('link', { name: 'AIP-477: <Check> the queue' })).toHaveLength(1);
    expect(container.textContent?.match(/477/g)).toHaveLength(1);
  });
  it('does not scan disabled Markdown or run enrichment when resolution returns no targets', async () => {
    vi.useFakeTimers();
    const scan = vi.spyOn(mentionScanner, 'scanTaskMentions');
    const support = { resolve: vi.fn().mockResolvedValue([]), navigate: vi.fn() };
    const { rerender } = render(description('AIP-477', support, false));
    await pause();
    expect(scan).not.toHaveBeenCalled();
    rerender(description('AIP-477', support));
    await pause();
    expect(scan).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('link')).toBeNull();
  });
  it('enriches plain/bold keys only, uses safe text, and dispatches mouse/keyboard link activation', async () => {
    vi.useFakeTimers();
    const support = { resolve: vi.fn().mockResolvedValue([ref]), navigate: vi.fn() };
    const raw =
      'AIP-477 **AIP-477** UNKNOWN-3 `AIP-477` [AIP-477](https://example.test)\n\n```\nAIP-477\n```';
    const { container } = render(description(raw, support));
    await pause();
    expect(support.resolve).toHaveBeenCalledWith(['AIP-477', 'UNKNOWN-3']);
    const links = screen.getAllByRole('link', { name: 'AIP-477: <Check> the queue' });
    expect(links).toHaveLength(2);
    expect(container.querySelector('strong a')).not.toBeNull();
    expect(container.querySelector('check')).toBeNull();
    expect(container.querySelectorAll('code a')).toHaveLength(0);
    expect(screen.getByRole('link', { name: 'AIP-477' }).getAttribute('href')).toBe(
      'https://example.test',
    );
    fireEvent.click(links[0]!);
    // Enter on a native anchor dispatches click; detail=0 is keyboard activation.
    fireEvent.click(links[1]!, { detail: 0 });
    expect(support.navigate).toHaveBeenCalledTimes(2);
    expect(support.navigate).toHaveBeenLastCalledWith(ref);
  });
  it('is opt-in and refreshes names without accepting a late response after removing the key', async () => {
    vi.useFakeTimers();
    const first = { resolve: vi.fn().mockResolvedValue([ref]), navigate: vi.fn() };
    const { rerender } = render(description('AIP-477', first, false));
    await pause();
    expect(first.resolve).not.toHaveBeenCalled();
    rerender(description('AIP-477', first));
    await pause();
    expect(screen.getByRole('link').textContent).toBe('AIP-477: <Check> the queue');
    const renamed = {
      ...first,
      resolve: vi.fn().mockResolvedValue([{ ...ref, title: 'Renamed' }]),
    };
    rerender(description('AIP-477', renamed));
    await pause();
    expect(screen.getByRole('link').textContent).toBe('AIP-477: Renamed');
    let finish!: (refs: TaskReference[]) => void;
    const pending = {
      ...first,
      resolve: vi.fn(
        () =>
          new Promise<TaskReference[]>((resolve) => {
            finish = resolve;
          }),
      ),
    };
    rerender(description('AIP-477', pending));
    await pause();
    rerender(description('removed', pending));
    await act(async () => finish([ref]));
    expect(screen.queryByRole('link')).toBeNull();
  });
  it('keeps six semantic headings and a visible separator in reading mode', () => {
    const { container } = render(
      <Markdown
        text={'# One\n## Two\n### Three\n#### Four\n##### Five\n###### Six\n\n---\n\nAfter'}
      />,
    );
    expect(screen.getAllByRole('heading')).toHaveLength(6);
    expect(container.querySelector('hr')).not.toBeNull();
    expect(container.firstElementChild?.className).toContain('[&_hr]:border-t');
  });
  it('drops a revoked target on a fresh access/task snapshot', async () => {
    vi.useFakeTimers();
    const support = { resolve: vi.fn().mockResolvedValue([ref]), navigate: vi.fn() };
    const { rerender } = render(description('AIP-477', support));
    await pause();
    expect(screen.queryByRole('link')).not.toBeNull();
    rerender(description('AIP-477', { ...support, resolve: vi.fn().mockResolvedValue([]) }));
    expect(screen.queryByRole('link')).toBeNull();
    await pause();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('AIP-477')).not.toBeNull();
  });
  it('opts the actual task field into decorations while leaving its Markdown source unchanged', async () => {
    vi.useFakeTimers();
    const support = { resolve: vi.fn().mockResolvedValue([ref]), navigate: vi.fn() };
    const raw = 'AIP-477 **AIP-477** `AIP-477`';
    const changed = vi.fn();
    render(
      <TaskMentionsProvider support={support}>
        <TaskDescriptionScope>
          <MarkdownField aria-label="Task description" value={raw} onChange={changed} />
        </TaskDescriptionScope>
      </TaskMentionsProvider>,
    );
    await pause();
    expect(screen.getAllByRole('link', { name: 'AIP-477: <Check> the queue' })).toHaveLength(2);
    expect(support.resolve).toHaveBeenCalledWith(['AIP-477']);
    expect(changed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
    expect(
      (screen.getByRole('textbox', { name: 'Task description' }) as HTMLTextAreaElement).value,
    ).toBe(raw);
    expect(changed).not.toHaveBeenCalled();
  });
});
