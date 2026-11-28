import {
  Bold,
  Code,
  Code2,
  Heading,
  Minus,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Quote,
  Strikethrough,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useRef } from 'react';

import { cn } from '../../lib/browser/cn.ts';
import type { MarkupAction } from '../../lib/markdown/markdownMarkup.ts';
import { Toolbar, ToolbarButton, ToolbarSeparator } from '../layout/toolbar.tsx';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '../overlays/dropdown-menu.tsx';

const ACTIONS: { action: MarkupAction; icon: LucideIcon; separated?: boolean }[] = [
  { action: 'horizontalRule', icon: Minus },
  { action: 'bold', icon: Bold },
  { action: 'italic', icon: Italic },
  { action: 'strike', icon: Strikethrough },
  { action: 'bulletList', icon: List, separated: true },
  { action: 'numberedList', icon: ListOrdered },
  { action: 'taskList', icon: ListChecks },
  { action: 'quote', icon: Quote },
  { action: 'code', icon: Code, separated: true },
  { action: 'codeBlock', icon: Code2 },
  { action: 'link', icon: Link },
];

/** Formatting actions and the source toggle of a Markdown field. */
export function MarkupToolbar({
  editing,
  source,
  onSource,
  onMark,
}: {
  editing: boolean;
  source: boolean;
  onSource: () => void;
  onMark: (action: MarkupAction, level?: number) => void;
}) {
  const { t } = useTranslation();
  const caption = (action: MarkupAction) => t(`queue.form.markup.${action}`);
  return (
    <Toolbar aria-label={t('queue.form.markupToolbar')}>
      <HeadingMenu disabled={!editing || source} onMark={onMark} />
      {ACTIONS.map(({ action, icon: Icon, separated }) => (
        <span key={action} className="contents">
          {separated ? <ToolbarSeparator /> : null}
          <ToolbarButton
            aria-label={caption(action)}
            title={caption(action)}
            disabled={!editing || source}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onMark(action)}
          >
            <Icon aria-hidden />
          </ToolbarButton>
        </span>
      ))}
      <ToolbarButton
        className={cn('ml-auto w-auto px-2', source && 'bg-accent text-foreground')}
        aria-pressed={source}
        title={t('queue.form.markdownSource')}
        onClick={onSource}
      >
        <Code2 aria-hidden />
        {t('queue.form.markdownSource')}
      </ToolbarButton>
    </Toolbar>
  );
}

function HeadingMenu({
  disabled,
  onMark,
}: {
  disabled: boolean;
  onMark: (action: MarkupAction, level?: number) => void;
}) {
  const { t } = useTranslation();
  const pendingLevel = useRef<number | null>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <ToolbarButton disabled={disabled} aria-label={t('queue.form.markup.heading')}>
          <Heading aria-hidden />
        </ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        onCloseAutoFocus={(event) => {
          if (pendingLevel.current === null) return;
          event.preventDefault();
          const level = pendingLevel.current;
          pendingLevel.current = null;
          onMark('heading', level);
        }}
      >
        {[1, 2, 3, 4, 5, 6].map((level) => (
          <DropdownMenuItem
            key={level}
            onSelect={() => {
              pendingLevel.current = level;
            }}
          >
            {t('queue.form.markup.headingLevel', { level })}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
