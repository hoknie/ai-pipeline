// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { history, undoDepth, undo } from 'prosemirror-history';
import { parseEditorDocument } from '../src/shared/lib/markdown/editorDocument.ts';
import {
  editorMentionsPlugin,
  mentionPluginKey,
} from '../src/shared/ui/forms/mentions/editorPlugin.ts';
import { editorMentionRanges } from '../src/shared/ui/forms/mentions/editorRanges.ts';
import type { TaskReference } from '../src/shared/lib/markdown/mentions/types.ts';
import { editorSchema } from '../src/shared/lib/markdown/editorSchema.ts';

const ref: TaskReference = {
  key: 'AIP-477',
  repository: '/other',
  id: 'item477',
  ref: 'item',
  title: 'Check queue',
};
let view: EditorView;
afterEach(() => {
  view?.destroy();
  document.body.replaceChildren();
  vi.useRealTimers();
});

function editor(raw: string) {
  const host = document.createElement('div');
  document.body.append(host);
  view = new EditorView(host, {
    state: EditorState.create({
      doc: parseEditorDocument(raw),
      plugins: [history(), editorMentionsPlugin()],
    }),
    dispatchTransaction(tr) {
      view.updateState(view.state.apply(tr));
    },
  });
  return view;
}

describe('editor mention decorations', () => {
  it('retains formatting-split keys and resets URL boundaries at hard breaks', () => {
    const doc = parseEditorDocument('https://example.test/path  \nAIP-**477**');
    const ranges = editorMentionRanges(doc);
    expect(ranges.map(({ key }) => key)).toEqual(['AIP-477']);
    expect(doc.textBetween(ranges[0]!.from, ranges[0]!.to)).toBe('AIP-477');
  });
  it('scans formatted text but not code/links/URL pieces, including formatting-split URL tokens', () => {
    expect(
      editorMentionRanges(
        parseEditorDocument(
          'AIP-477 **AIP-477** UNKNOWN-1 `AIP-477` [AIP-477](#x) https://example/**AIP-477**',
        ),
      ).map((range) => range.key),
    ).toEqual(['AIP-477', 'AIP-477', 'UNKNOWN-1']);
  });
  it('excludes code blocks created by the toolbar as well as imported fences', () => {
    const text = editorSchema.text('AIP-477');
    const doc = editorSchema.nodes.doc!.create(null, [
      editorSchema.nodes.code_block!.create(null, text),
      editorSchema.nodes.paragraph!.create(null, text),
    ]);
    expect(editorMentionRanges(doc).map((range) => range.key)).toEqual(['AIP-477']);
    expect(editorMentionRanges(parseEditorDocument('```\nAIP-477\n```'))).toEqual([]);
  });
  it('enriches without changing document, selection or undo; supports a fresh title', async () => {
    vi.useFakeTimers();
    editor('AIP-477 **AIP-477** UNKNOWN-1');
    const doc = view.state.doc;
    const selection = view.state.selection;
    const navigate = vi.fn();
    const resolve = vi.fn().mockResolvedValue([ref]);
    view.dispatch(
      view.state.tr.setMeta(mentionPluginKey, { resolve, navigate }).setMeta('addToHistory', false),
    );
    await vi.advanceTimersByTimeAsync(220);
    expect(resolve).toHaveBeenCalledWith(['AIP-477', 'UNKNOWN-1']);
    expect(view.dom.querySelectorAll('a')).toHaveLength(2);
    expect(view.dom.querySelector('strong a')).not.toBeNull();
    expect(view.state.doc).toBe(doc);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(undoDepth(view.state)).toBe(0);
    view.dom.querySelector('a')!.click();
    expect(navigate).toHaveBeenCalledWith(ref);
    view.dispatch(
      view.state.tr
        .setMeta(mentionPluginKey, {
          resolve: async () => [{ ...ref, title: 'New title' }],
          navigate,
        })
        .setMeta('addToHistory', false),
    );
    await vi.advanceTimersByTimeAsync(220);
    expect(view.dom.textContent).toContain(': New title');
    view.dispatch(view.state.tr.insertText('x', 1));
    expect(undoDepth(view.state)).toBe(1);
    undo(view.state, view.dispatch);
    expect(view.state.doc.eq(doc)).toBe(true);
  });
  it('ignores a response after the authored key is removed', async () => {
    vi.useFakeTimers();
    editor('AIP-477');
    let finish!: (refs: TaskReference[]) => void;
    const resolve = vi.fn(
      () =>
        new Promise<TaskReference[]>((done) => {
          finish = done;
        }),
    );
    view.dispatch(view.state.tr.setMeta(mentionPluginKey, { resolve, navigate: vi.fn() }));
    await vi.advanceTimersByTimeAsync(220);
    view.dispatch(view.state.tr.delete(1, 8));
    finish([ref]);
    await Promise.resolve();
    expect(view.dom.querySelector('a')).toBeNull();
    expect(view.state.doc.textContent).toBe('');
  });
});
