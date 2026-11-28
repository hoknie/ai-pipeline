// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EditorView } from 'prosemirror-view';
import { NodeSelection, TextSelection } from 'prosemirror-state';
import { undo, undoDepth } from 'prosemirror-history';
import { MarkdownField } from '../src/shared/ui/forms/MarkdownField.tsx';
import { Markdown } from '../src/shared/ui/layout/Markdown.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
beforeEach(() => {
  // jsdom has no layout; selection semantics are checked against EditorState.
  vi.spyOn(EditorView.prototype, 'coordsAtPos').mockReturnValue({
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  });
  vi.spyOn(EditorView.prototype, 'posAtCoords').mockReturnValue(null);
});

function Field({
  initial = '',
  onChange,
}: {
  initial?: string;
  onChange?: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <MarkdownField
      aria-label="Description"
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

function surface(editor: HTMLElement) {
  return editor.parentElement!.parentElement!;
}

it.each(['', 'Hello'])('focuses the free field surface at the start: %s', (initial) => {
  render(<Field initial={initial} />);
  const editor = screen.getByRole('textbox');
  fireEvent.mouseDown(surface(editor), { button: 0 });
  expect(document.activeElement).toBe(editor);
  fireEvent.paste(editor, {
    clipboardData: { getData: (type: string) => (type === 'text/plain' ? 'x' : '') },
  });
  expect(editor.textContent).toBe(`x${initial}`);
});

it('keeps fields independent and ignores disabled fields and secondary clicks', () => {
  render(
    <>
      <MarkdownField aria-label="Task" value="task" onChange={vi.fn()} />
      <MarkdownField aria-label="Group" value="group" onChange={vi.fn()} />
      <MarkdownField aria-label="Locked" value="locked" onChange={vi.fn()} disabled />
    </>,
  );
  const task = screen.getByRole('textbox', { name: 'Task' });
  const group = screen.getByRole('textbox', { name: 'Group' });
  fireEvent.mouseDown(surface(group), { button: 0 });
  expect(document.activeElement).toBe(group);
  fireEvent.mouseDown(surface(task), { button: 2 });
  fireEvent.mouseDown(surface(screen.getByRole('textbox', { name: 'Locked' })), { button: 0 });
  expect(document.activeElement).toBe(group);
  fireEvent.mouseDown(surface(task), { button: 0 });
  expect(document.activeElement).toBe(task);
});

it.each(['---', '```ts\nconst value = 1;\n```'].flatMap((atom) => [atom, `${atom}\n\nTail`]))(
  'places a text caret before a leading atom without replacing it: %s',
  (initial) => {
    const updates = vi.spyOn(EditorView.prototype, 'updateState');
    render(<Field initial={initial} />);
    const editor = screen.getByRole('textbox');
    fireEvent.mouseDown(surface(editor), { button: 0 });
    const view = updates.mock.instances[0] as EditorView;
    expect(document.activeElement).toBe(editor);
    expect(view.state.selection).toBeInstanceOf(TextSelection);
    expect(view.state.selection.from).toBe(1);
    expect(view.state.selection.empty).toBe(true);
    act(() => view.dispatch(view.state.tr.insertText('Typed')));
    expect(view.state.doc.firstChild?.textContent).toBe('Typed');
    expect(editor.querySelector(initial.startsWith('---') ? 'hr' : 'pre')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(`Typed\n\n${initial}`);
    fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
    expect(screen.getByRole('textbox').querySelector('p')?.textContent).toBe('Typed');
    expect(
      screen.getByRole('textbox').querySelector(initial.startsWith('---') ? 'hr' : 'pre'),
    ).not.toBeNull();
  },
);

it.each(['---', '```ts\r\nconst value = 1;\r\n```'])(
  'keeps focusing before %s out of source and history and preserves untouched separators',
  (atom) => {
    const initial = `${atom}\r\n\r\n\r\nTail`;
    const onChange = vi.fn();
    const updates = vi.spyOn(EditorView.prototype, 'updateState');
    render(<Field initial={initial} onChange={onChange} />);
    const editor = screen.getByRole('textbox');
    fireEvent.mouseDown(surface(editor), { button: 0 });
    const view = updates.mock.instances[0] as EditorView;
    fireEvent.mouseDown(surface(editor), { button: 0 });
    expect(onChange).not.toHaveBeenCalled();
    expect(undoDepth(view.state)).toBe(0);
    act(() => view.dispatch(view.state.tr.insertText('Typed')));
    expect(onChange).toHaveBeenLastCalledWith(`Typed\n\n${initial}`);
    expect(undoDepth(view.state)).toBe(1);
    fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
    expect(onChange).toHaveBeenLastCalledWith(initial);
    expect(editor.querySelector(atom === '---' ? 'hr' : 'pre')).not.toBeNull();
    fireEvent.keyDown(editor, { key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith(`Typed\n\n${initial}`);
    fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
    // Textarea DOM values normalize CRLF; the callback above checks exact source bytes.
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      `Typed\n\n${initial}`.replaceAll('\r\n', '\n'),
    );
  },
);

it('preserves source when typing elsewhere after focusing before an atom', () => {
  const initial = '---\r\n\r\n\r\nTail';
  const onChange = vi.fn();
  const updates = vi.spyOn(EditorView.prototype, 'updateState');
  render(<Field initial={initial} onChange={onChange} />);
  const editor = screen.getByRole('textbox');
  fireEvent.mouseDown(surface(editor), { button: 0 });
  const view = updates.mock.instances[0] as EditorView;
  act(() =>
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, view.state.doc.content.size - 1))
        .insertText('!'),
    ),
  );
  expect(onChange).toHaveBeenLastCalledWith(`${initial}!`);
});

it('preserves raw inline images when applying and undoing a heading', async () => {
  const original = 'See ![diagram](diagram.png) today';
  render(<Field initial={original} />);
  const editor = screen.getByRole('textbox');
  fireEvent.keyDown(screen.getByRole('button', { name: 'Heading' }), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Heading 3' }));
  await waitFor(() =>
    expect(editor.querySelector('h3 [data-raw-inline]')?.textContent).toBe(
      '![diagram](diagram.png)',
    ),
  );
  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
  expect(editor.querySelector('p [data-raw-inline]')?.textContent).toBe('![diagram](diagram.png)');
  fireEvent.keyDown(editor, { key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true });
  fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(`### ${original}`);
  fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
  expect(screen.getByRole('textbox').querySelector('h3')?.textContent).toBe(original);
});

it('inserts a rule before an ATX heading without creating a Setext heading on save', () => {
  const updates = vi.spyOn(EditorView.prototype, 'updateState');
  render(<Field initial={'Before\n# After'} />);
  const editor = screen.getByRole('textbox');
  fireEvent.mouseDown(surface(editor), { button: 0 });
  const view = updates.mock.instances[0] as EditorView;
  const headingStart = view.state.doc.firstChild!.nodeSize + 1;
  act(() =>
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, headingStart))),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Horizontal rule' }));
  expect(editor.querySelectorAll('hr')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
    'Before\n\n---\n\n# After',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
  const reopened = screen.getByRole('textbox');
  expect(reopened.querySelectorAll('hr')).toHaveLength(1);
  expect(reopened.querySelector('p')?.textContent).toBe('Before');
  expect(reopened.querySelector('h1')?.textContent).toBe('After');
  expect(reopened.querySelector('h2')).toBeNull();
});

it.each(['\n', '\r\n'])(
  'keeps a rule semantic when replacing a fenced block after a single %j',
  (newline) => {
    const initial = ['Before', '```ts', 'const value = 1;', '```', '', 'Tail'].join(newline);
    const onChange = vi.fn();
    const updates = vi.spyOn(EditorView.prototype, 'updateState');
    render(<Field initial={initial} onChange={onChange} />);
    const editor = screen.getByRole('textbox');
    fireEvent.mouseDown(surface(editor), { button: 0 });
    const view = updates.mock.instances[0] as EditorView;
    act(() =>
      view.dispatch(
        view.state.tr.setSelection(
          NodeSelection.create(view.state.doc, view.state.doc.firstChild!.nodeSize),
        ),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Horizontal rule' }));
    const saved = `Before${newline}${newline}---${newline}${newline}Tail`;
    expect(onChange).toHaveBeenLastCalledWith(saved);
    expect(editor.querySelectorAll('hr')).toHaveLength(1);
    expect(editor.querySelector('pre')).toBeNull();
    fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
    expect(onChange).toHaveBeenLastCalledWith(initial);
    expect(editor.querySelector('pre')).not.toBeNull();
    fireEvent.keyDown(editor, { key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith(saved);
    fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      saved.replaceAll('\r\n', '\n'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
    const reopened = screen.getByRole('textbox');
    expect(reopened.querySelectorAll('hr')).toHaveLength(1);
    expect(reopened.querySelector('h2')).toBeNull();
    expect([...reopened.querySelectorAll('p')].map((node) => node.textContent)).toEqual([
      'Before',
      'Tail',
    ]);
  },
);

it.each(['\n', '\r\n'])(
  'keeps a rule semantic when replacing multiple headings after a single %j',
  (newline) => {
    const initial = ['Before', '# One', '# Two', '', 'Tail'].join(newline);
    const onChange = vi.fn();
    const updates = vi.spyOn(EditorView.prototype, 'updateState');
    render(<Field initial={initial} onChange={onChange} />);
    const editor = screen.getByRole('textbox');
    fireEvent.mouseDown(surface(editor), { button: 0 });
    const view = updates.mock.instances[0] as EditorView;
    const from = view.state.doc.firstChild!.nodeSize;
    const to = from + view.state.doc.child(1).nodeSize + view.state.doc.child(2).nodeSize;
    act(() =>
      view.dispatch(
        view.state.tr.setSelection(
          new TextSelection(view.state.doc.resolve(from), view.state.doc.resolve(to)),
        ),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Horizontal rule' }));
    const saved = `Before${newline}${newline}---${newline}${newline}Tail`;
    expect(onChange).toHaveBeenLastCalledWith(saved);
    expect(view.state.doc.childCount).toBe(3);
    fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
    expect(onChange).toHaveBeenLastCalledWith(initial);
    fireEvent.keyDown(editor, { key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith(saved);
    fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      saved.replaceAll('\r\n', '\n'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
    const reopened = screen.getByRole('textbox');
    expect(
      [...reopened.querySelectorAll('p, hr, h1, h2')].map((node) => [
        node.tagName,
        node.textContent,
      ]),
    ).toEqual([
      ['P', 'Before'],
      ['HR', ''],
      ['P', 'Tail'],
    ]);
  },
);

it('does not reset a text selection on pointer interaction with content', () => {
  const updates = vi.spyOn(EditorView.prototype, 'updateState');
  render(<Field initial="Hello world" />);
  const editor = screen.getByRole('textbox');
  fireEvent.mouseDown(surface(editor), { button: 0 });
  const view = updates.mock.instances[0] as EditorView;
  act(() => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 7))));
  fireEvent.mouseDown(editor.querySelector('p')!, { button: 0 });
  expect(view.state.selection.from).toBe(7);
});

it.each([1, 2, 3, 4, 5, 6])(
  'applies heading %i, returns focus and roundtrips source',
  async (level) => {
    render(<Field initial="Title" />);
    const editor = screen.getByRole('textbox');
    fireEvent.keyDown(screen.getByRole('button', { name: 'Heading' }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitem', { name: `Heading ${level}` }));
    await waitFor(() => expect(editor.querySelector(`h${level}`)?.textContent).toBe('Title'));
    await waitFor(() => expect(document.activeElement).toBe(editor));
    fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
    expect(editor.querySelector('p')?.textContent).toBe('Title');
    fireEvent.keyDown(editor, { key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      `${'#'.repeat(level)} Title`,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
    expect(screen.getByRole('textbox').querySelector(`h${level}`)?.textContent).toBe('Title');
  },
);

it('inserts one undoable rule without losing either side of a paragraph', () => {
  const updates = vi.spyOn(EditorView.prototype, 'updateState');
  render(<Field initial="beforeafter" />);
  const editor = screen.getByRole('textbox');
  fireEvent.mouseDown(surface(editor), { button: 0 });
  const view = updates.mock.instances[0] as EditorView;
  vi.spyOn(view, 'coordsAtPos').mockReturnValue({ left: 0, right: 0, top: 0, bottom: 0 });
  act(() => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 7))));
  fireEvent.click(screen.getByRole('button', { name: 'Horizontal rule' }));
  expect(editor.querySelector('hr')).not.toBeNull();
  expect([...editor.querySelectorAll('p')].map((node) => node.textContent)).toEqual([
    'before',
    'after',
  ]);
  expect(editor.textContent).toBe('beforeafter');
  expect(undoDepth(view.state)).toBe(1);
  act(() => {
    undo(view.state, view.dispatch);
  });
  expect(editor.querySelector('hr')).toBeNull();
  expect(editor.textContent).toBe('beforeafter');
  fireEvent.click(screen.getByRole('button', { name: 'Horizontal rule' }));
  fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toMatch(
    /before\n\n(?:---|\* \* \*)\n\nafter/,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Markdown source' }));
  expect(screen.getByRole('textbox').querySelector('hr')).not.toBeNull();
});

it('undoes heading formatting separately from the preceding text edit', async () => {
  render(<Field initial="Title" />);
  const editor = screen.getByRole('textbox');
  fireEvent.mouseDown(surface(editor), { button: 0 });
  fireEvent.paste(editor, {
    clipboardData: { getData: (type: string) => (type === 'text/plain' ? 'New ' : '') },
  });
  fireEvent.keyDown(screen.getByRole('button', { name: 'Heading' }), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Heading 3' }));
  await waitFor(() => expect(editor.querySelector('h3')?.textContent).toBe('New Title'));
  fireEvent.paste(editor, {
    clipboardData: { getData: (type: string) => (type === 'text/plain' ? 'added ' : '') },
  });
  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
  expect(editor.querySelector('h3')?.textContent).toBe('New Title');
  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
  expect(editor.querySelector('p')?.textContent).toBe('New Title');
  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
  expect(editor.textContent).toBe('Title');
});

it('renders the saved heading levels and rule semantically in the read view', () => {
  const source =
    [1, 2, 3, 4, 5, 6].map((level) => `${'#'.repeat(level)} Level ${level}`).join('\n\n') +
    '\n\nBefore\n\n---\n\nAfter';
  const { container } = render(<Markdown text={source} />);
  for (let level = 1; level <= 6; level++) {
    expect(screen.getByRole('heading', { level, name: `Level ${level}` })).toBeTruthy();
  }
  const rule = screen.getByRole('separator');
  expect(rule.previousElementSibling?.textContent).toBe('Before');
  expect(rule.nextElementSibling?.textContent).toBe('After');
  expect(container.querySelectorAll('hr')).toHaveLength(1);
});
