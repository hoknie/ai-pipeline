import { ChevronDown, type LucideIcon } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';

import { cn } from '../../../lib/browser/cn.ts';
import { Popover, PopoverContent, PopoverTrigger } from '../../overlays/popover.tsx';
import { PickerChips, type ValueLook } from '../picker/pickerParts.tsx';
import { FilterList, type FilterOption } from './FilterList.tsx';

export type { FilterOption };

type FilterFieldProps = {
  id?: string;
  label: string;
  icon: LucideIcon;
  /** A toolbar has room for the chips beside the button. In a column they wrap below it. */
  inline?: boolean;
  options: FilterOption[];
  selected: string[];
  onChange: (values: string[]) => void;
  clearLabel: string;
  renderList?: (listId: string) => ReactNode;
  chipLimit?: number;
  look?: ValueLook;
  disabled?: boolean;
};

/** A searchable filter with a named trigger and removable chips. Picking keeps the list open. */
export function FilterField({
  id,
  label,
  icon: Icon,
  inline = false,
  options,
  selected,
  onChange,
  clearLabel,
  look,
  disabled = false,
  renderList,
  chipLimit,
}: FilterFieldProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const labels = new Map(options.map((o) => [o.value, o.label]));
  const display = (value: string) => labels.get(value) ?? value;
  return (
    <div className="min-w-0 max-w-full">
      <Popover open={open} onOpenChange={setOpen}>
        <div
          className={cn(
            'flex min-h-8 max-w-full flex-wrap items-center gap-1 rounded-lg border border-dashed border-input',
            inline && 'pr-1',
            !disabled && 'hover:bg-accent',
            selected.length > 0 && 'border-solid border-primary/40 bg-primary/5',
            selected.length > 0 && (inline ? 'py-0.5' : 'px-2 pb-2'),
          )}
        >
          <FilterButton
            {...{ Icon, id, open, listId, disabled, label, inline }}
            active={selected.length > 0}
          />
          <PickerChips
            inherited={[]}
            values={selected.slice(0, chipLimit)}
            display={display}
            look={look}
            mark={undefined}
            disabled={disabled}
            onRemove={(value) => onChange(selected.filter((v) => v !== value))}
          />
          {chipLimit && selected.length > chipLimit && (
            <span
              className="pr-1 text-xs font-medium tabular-nums text-primary"
              title={selected.slice(chipLimit).map(display).join(', ')}
            >
              +{selected.length - chipLimit}
            </span>
          )}
        </div>
        <PopoverContent className={renderList ? 'w-auto p-0' : 'p-0'}>
          {renderList ? (
            renderList(listId)
          ) : (
            <FilterList
              label={label}
              listId={listId}
              options={options}
              selected={selected}
              onChange={onChange}
              disabled={disabled}
              clearLabel={clearLabel}
            />
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}

function FilterButton({
  Icon,
  id,
  label,
  listId,
  open,
  disabled,
  active,
  inline,
}: {
  Icon: LucideIcon;
  id: string | undefined;
  label: string;
  listId: string;
  open: boolean;
  disabled: boolean;
  active: boolean;
  inline: boolean;
}) {
  return (
    <PopoverTrigger asChild>
      <button
        type="button"
        role="combobox"
        aria-label={label}
        id={id}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        data-active={active}
        className={cn(
          'inline-flex min-h-7 items-center gap-1.5 rounded-lg px-2 text-left text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-60 data-[active=true]:text-primary',
          !inline && 'w-full gap-2',
          !inline && active && 'px-0',
        )}
      >
        <Icon className="size-3.5 shrink-0" aria-hidden />
        {label}
        <ChevronDown
          className={cn('size-3 shrink-0', !inline && 'ml-auto', open && 'rotate-180')}
          aria-hidden
        />
      </button>
    </PopoverTrigger>
  );
}
