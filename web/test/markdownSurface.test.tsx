// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { EditorView } from 'prosemirror-view';
import { undoDepth } from 'prosemirror-history';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { VisualEditor } from '../src/shared/ui/forms/markdown/VisualEditor.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup(value = 'First\n\nLast', disabled = false, grow = false) {
  const active = createRef<EditorView>();
  const visual = createRef<HTMLDivElement>();
  const onChange = vi.fn();
  render(
    <VisualEditor
      visual={visual}
      active={active}
      label="Body"
      value={value}
      onChange={onChange}
      disabled={disabled}
      grow={grow}
      height="12rem"
      onLink={vi.fn()}
    />,
  );
  const view = active.current!;
  const coords = vi.spyOn(view, 'posAtCoords').mockReturnValue(null);
  return { view, surface: visual.current!, coords, onChange };
}

it.each([false, true])('fills the entire field with the editable surface (grow=%s)', (grow) => {
  const { surface, view } = setup('', false, grow);
  expect(surface.className).toContain('flex flex-col');
  const host = view.dom.parentElement!;
  expect(host.className).toContain('flex-1 flex-col');
  expect(host.className).toContain('[&_.ProseMirror]:flex-1');
});

it.each(['', 'First\n\nLast'])('focuses padding without changing the document: %j', (value) => {
  const { view, surface, onChange } = setup(value);
  fireEvent.mouseDown(surface, { button: 0 });
  expect(view.hasFocus()).toBe(true);
  expect(view.state.selection.from).toBe(1);
  expect(onChange).not.toHaveBeenCalled();
  expect(undoDepth(view.state)).toBe(0);
});

it('focuses clicks on host padding', () => {
  const { view, onChange } = setup();
  fireEvent.mouseDown(view.dom.parentElement!, { button: 0, clientX: 20, clientY: 40 });
  expect(view.state.selection.from).toBe(1);
  expect(view.hasFocus()).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
});

it('does not intercept native selection inside the document', () => {
  const { view, coords } = setup();
  // Stop ProseMirror's own handler: only exercise the React surface handler.
  view.setProps({ handleDOMEvents: { mousedown: () => true } });
  fireEvent.mouseDown(view.dom.querySelector('p')!, { button: 0 });
  expect(coords).not.toHaveBeenCalled();
});

it.each([true, false])(
  'ignores disabled fields or non-primary clicks (disabled=%s)',
  (disabled) => {
    const { view, surface, coords, onChange } = setup('Text', disabled);
    fireEvent.mouseDown(surface, { button: disabled ? 0 : 2 });
    expect(coords).not.toHaveBeenCalled();
    expect(view.hasFocus()).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  },
);

it('provides a non-destructive caret before an atom-only document', () => {
  const { view, surface, onChange } = setup('---');
  fireEvent.mouseDown(surface, { button: 0 });
  expect(view.state.doc.child(1).type.name).toBe('horizontal_rule');
  expect(view.state.selection.$from.parent.type.name).toBe('paragraph');
  expect(view.hasFocus()).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
  expect(undoDepth(view.state)).toBe(0);
});
