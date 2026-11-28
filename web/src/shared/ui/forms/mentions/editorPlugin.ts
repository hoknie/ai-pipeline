import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import type { TaskMentionSupport, TaskReference } from '../../../lib/markdown/mentions/types.ts';
import { taskReferenceHref } from '../../../lib/markdown/mentions/types.ts';
import { editorMentionRanges } from './editorRanges.ts';
import type { Node } from 'prosemirror-model';

export const mentionPluginKey = new PluginKey<TaskMentionSupport | null>('taskMentions');

export function editorMentionsPlugin() {
  let decorations = DecorationSet.empty;
  let decoratedDoc: Node | null = null;
  let decoratedSupport: TaskMentionSupport | null = null;
  return new Plugin<TaskMentionSupport | null>({
    key: mentionPluginKey,
    state: {
      init: () => null,
      apply: (tr, value) =>
        tr.getMeta(mentionPluginKey) === undefined ? value : tr.getMeta(mentionPluginKey),
    },
    props: {
      decorations: (state) =>
        decoratedDoc === state.doc && decoratedSupport === mentionPluginKey.getState(state)
          ? decorations
          : DecorationSet.empty,
    },
    view(view) {
      let generation = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const refresh = (editor: EditorView) => {
        const request = ++generation;
        clearTimeout(timer);
        decorations = DecorationSet.empty;
        const support = mentionPluginKey.getState(editor.state);
        if (!support) return;
        const doc = editor.state.doc;
        const ranges = editorMentionRanges(doc);
        if (!ranges.length) return;
        timer = setTimeout(() => {
          void support
            .resolve([...new Set(ranges.map((range) => range.key))])
            .then((refs) => {
              if (request !== generation || editor.isDestroyed || editor.state.doc !== doc) return;
              const byKey = new Map(refs.map((ref) => [ref.key, ref]));
              decoratedDoc = doc;
              decoratedSupport = support;
              decorations = DecorationSet.create(
                doc,
                ranges.flatMap((range) => {
                  const ref = byKey.get(range.key);
                  return ref
                    ? [
                        Decoration.inline(range.from, range.to, { class: 'text-primary' }),
                        Decoration.widget(range.to, () => mentionLink(ref, support), {
                          side: -1,
                          ignoreSelection: true,
                          stopEvent: () => true,
                        }),
                      ]
                    : [];
                }),
              );
              // Redraw decorations only: no document transaction or history entry.
              editor.updateState(editor.state);
            })
            .catch(() => undefined);
        }, 200);
      };
      refresh(view);
      return {
        update(editor, previous) {
          if (
            previous.doc !== editor.state.doc ||
            mentionPluginKey.getState(previous) !== mentionPluginKey.getState(editor.state)
          )
            refresh(editor);
        },
        destroy() {
          ++generation;
          clearTimeout(timer);
          decorations = DecorationSet.empty;
        },
      };
    },
  });
}

function mentionLink(ref: TaskReference, support: TaskMentionSupport): HTMLElement {
  const link = document.createElement('a');
  link.contentEditable = 'false';
  link.href = taskReferenceHref(ref);
  link.textContent = `: ${ref.title}`;
  link.setAttribute('aria-label', `${ref.key}: ${ref.title}`);
  link.className = 'text-primary underline';
  link.addEventListener('mousedown', (event) => event.stopPropagation());
  link.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    support.navigate(ref);
  });
  return link;
}
