import { ChevronDown, ListFilter, RotateCcw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '../../../shared/ui/forms/button.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../../../shared/ui/layout/collapsible.tsx';

/** The frame of a take filter: a collapsible block with a counter and reset button. */
export function FilterBlock({
  count,
  running,
  locked,
  onReset,
  children,
}: {
  /** How many values are chosen over all fields. */
  count: number;
  /** The queue runs: the fields are locked and the block says so. */
  running: boolean;
  /** The fields and the reset are locked (the queue runs or a change is on its way). */
  locked: boolean;
  onReset: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<boolean | null>(null);
  const expanded = open ?? count > 0;
  return (
    <Collapsible
      open={expanded}
      onOpenChange={setOpen}
      aria-label={t('queue.filter.label')}
      className="flex flex-wrap items-center gap-2 border-t px-3 py-2.5"
    >
      <CollapsibleTrigger className="flex items-center gap-2 rounded text-sm font-medium hover:text-primary">
        <ListFilter className="size-4 text-muted-foreground" aria-hidden />
        {t('queue.filter.title')}
        {count > 0 && (
          <span className="rounded-full bg-primary/15 px-1.5 text-xs text-primary">{count}</span>
        )}
        <ChevronDown
          className={`size-4 text-muted-foreground transition-transform ${expanded ? 'rotate-180' : ''}`}
          aria-hidden
        />
      </CollapsibleTrigger>

      <CollapsibleContent className="flex min-w-0 flex-1 flex-wrap items-center gap-2 @max-xl:order-last @max-xl:basis-full">
        {children}
      </CollapsibleContent>
      {expanded && (
        <Button
          className="ml-auto text-muted-foreground"
          variant="ghost"
          size="icon"
          aria-label={t('queue.filter.reset')}
          title={t('queue.filter.reset')}
          disabled={locked || count === 0}
          onClick={onReset}
        >
          <RotateCcw aria-hidden />
        </Button>
      )}
      {running && expanded && (
        <span className="order-last w-full text-xs text-muted-foreground">
          {t('queue.filter.locked')}
        </span>
      )}
    </Collapsible>
  );
}
