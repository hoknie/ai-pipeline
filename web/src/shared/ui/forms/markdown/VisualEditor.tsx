import type { RefObject } from 'react';
import type { EditorView } from 'prosemirror-view';
import { focusStart } from './commands.ts';
import { cn } from '../../../lib/browser/cn.ts';
import { EditableBlock } from './EditableBlock.tsx';

function activeHandlers(active: RefObject<EditorView | null>) {
  return {
    onActive: (view: EditorView) => {
      active.current = view;
    },
    onDestroy: (view: EditorView) => {
      if (active.current === view) active.current = null;
    },
  };
}

function Placeholder({ text }: { text?: string }) {
  return (
    <span aria-hidden className="pointer-events-none absolute text-muted-foreground">
      {text}
    </span>
  );
}

export function VisualEditor({
  visual,
  active,
  id,
  label,
  value,
  onChange,
  placeholder,
  disabled,
  grow,
  height,
  className,
  onLink,
}: {
  visual: RefObject<HTMLDivElement | null>;
  active: RefObject<EditorView | null>;
  id?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  grow: boolean;
  height: string;
  className?: string | undefined;
  onLink: (view: EditorView) => void;
}) {
  const empty = value.trim() === '';
  return (
    <div
      ref={visual}
      onMouseDown={(event) => {
        if (disabled || event.button !== 0) return;
        const target = event.target as HTMLElement;
        // Only the empty surface and its host padding belong to this shortcut.
        if (target !== event.currentTarget && !target.hasAttribute('data-editor-host')) return;
        const editor = active.current;
        if (!editor || editor.isDestroyed) return;
        event.preventDefault();
        focusStart(editor.state, editor.dispatch);
        editor.focus();
      }}
      className={cn(
        'relative flex flex-col rounded-md border border-input bg-card px-2.5 py-1.5 text-sm',
        grow && 'flex-1',
        className,
      )}
      style={{ minHeight: height }}
    >
      {empty ? <Placeholder text={placeholder} /> : null}
      <EditableBlock
        raw={value}
        id={id}
        label={label}
        placeholder={placeholder}
        disabled={disabled}
        {...activeHandlers(active)}
        onChange={onChange}
        onLink={onLink}
      />
    </div>
  );
}
