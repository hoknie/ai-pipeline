import { useLayoutEffect, type RefObject } from 'react';
import type { EditorView } from 'prosemirror-view';
import { useDescriptionMentions } from './TaskMentions.tsx';
import { mentionPluginKey } from './editorPlugin.ts';

export function useEditorMentions(view: RefObject<EditorView | null>) {
  const support = useDescriptionMentions();
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor || editor.isDestroyed) return;
    editor.dispatch(
      editor.state.tr.setMeta(mentionPluginKey, support).setMeta('addToHistory', false),
    );
  });
}
