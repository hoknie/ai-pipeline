import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { EditorView } from 'prosemirror-view';
import { cn } from '../../lib/browser/cn.ts';
import type { MarkupAction } from '../../lib/markdown/markdownMarkup.ts';
import { MarkupToolbar } from './MarkupToolbar.tsx';
import { commands, headingCommand } from './markdown/commands.ts';
import { MarkdownSource } from './markdown/MarkdownSource.tsx';
import { VisualEditor } from './markdown/VisualEditor.tsx';
import { LinkEditor } from './markdown/LinkEditor.tsx';
import { closeHistory } from 'prosemirror-history';

interface MarkdownFieldProps {
  id?: string;
  'aria-label': string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
  grow?: boolean;
  bounded?: boolean;
}

function useToggleFocus(
  source: boolean,
  area: RefObject<HTMLTextAreaElement | null>,
  visual: RefObject<HTMLDivElement | null>,
) {
  const pending = useRef(false);
  useLayoutEffect(() => {
    if (!pending.current) return;
    pending.current = false;
    if (source) area.current?.focus();
    else visual.current?.querySelector<HTMLElement>('[role="textbox"]')?.focus();
  }, [source]);
  return pending;
}

export function MarkdownField({
  id,
  'aria-label': label,
  value,
  onChange,
  rows = 4,
  placeholder,
  disabled,
  grow = false,
  bounded = false,
}: MarkdownFieldProps) {
  const [source, setSource] = useState(false);
  const [linkView, setLinkView] = useState<EditorView | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const visual = useRef<HTMLDivElement>(null);
  const active = useRef<EditorView | null>(null);
  const focusAfterToggle = useToggleFocus(source, area, visual);
  useLayoutEffect(() => {
    setLinkView(null);
  }, [disabled, value]);
  function mark(action: MarkupAction, level = 2) {
    const editor = active.current;
    if (!editor || editor.isDestroyed || disabled || source) return;
    if (action === 'link') {
      setLinkView(editor);
      return;
    }
    const command = action === 'heading' ? headingCommand(level) : commands[action];
    command?.(editor.state, (transaction) => editor.dispatch(closeHistory(transaction)), editor);
    editor.focus();
  }
  const height = `${Math.max(rows, 2) * 1.25 + 0.75}rem`;
  const limit = bounded
    ? 'max-h-[min(42dvh,28rem)] overflow-y-auto overscroll-contain [overflow-wrap:anywhere]'
    : undefined;
  return (
    <div className={cn('flex min-w-0 flex-col gap-2', grow && 'flex-1')}>
      <MarkupToolbar
        editing={!disabled}
        source={source}
        onSource={() => {
          focusAfterToggle.current = true;
          setLinkView(null);
          setSource(!source);
        }}
        onMark={mark}
      />
      {linkView && <LinkEditor view={linkView} close={() => setLinkView(null)} />}
      {source ? (
        <MarkdownSource
          inputRef={area}
          id={id}
          aria-label={label}
          rows={rows}
          className={grow ? 'flex-1' : limit}
          style={grow ? { minHeight: height } : undefined}
          value={value}
          placeholder={placeholder}
          readOnly={disabled}
          onChange={onChange}
        />
      ) : (
        <VisualEditor
          visual={visual}
          active={active}
          id={id}
          label={label}
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          disabled={disabled}
          grow={grow}
          height={bounded ? `min(${height}, 42dvh)` : height}
          className={limit}
          onLink={setLinkView}
        />
      )}
    </div>
  );
}
