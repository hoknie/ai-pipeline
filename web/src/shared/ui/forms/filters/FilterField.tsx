import { ChevronDown, type LucideIcon } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';

import { cn } from '../../../lib/browser/cn.ts';
import { Popover, PopoverContent, PopoverTrigger } from '../../overlays/popover.tsx';
import { AddTrigger, PickerChips, type ValueLook } from '../picker/pickerParts.tsx';
import { FilterList, type FilterOption } from './FilterList.tsx';

export type { FilterOption };

type FilterFieldProps = {
  id?: string;
  label: string;
  /** Use a compact filter button instead of the labeled field. */
  icon?: LucideIcon;
  options: FilterOption[];
  selected: string[];
  onChange: (values: string[]) => void;
  clearLabel: string;
  renderList?: (listId: string) => ReactNode;
  chipLimit?: number;
  look?: ValueLook;
  disabled?: boolean;
};

/**
 * A multiselect filter: a label above a frame with chips of the chosen values and «Add», which
 * opens a searchable list. Choosing does not close the list.
 */
export function FilterField({
  id,
  label,
  icon: Icon,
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
    <div className={Icon ? 'min-w-0 max-w-full' : 'flex flex-col gap-1'}>
      {!Icon && <span className="text-xs text-muted-foreground">{label}</span>}
      <Popover open={open} onOpenChange={setOpen}>
        <div
          className={
            Icon
              ? cn(
                  'flex min-h-8 max-w-full flex-wrap items-center gap-1 rounded-lg border border-dashed border-input pr-1 hover:bg-accent',
                  selected.length > 0 && 'border-solid border-primary/40 bg-primary/5 py-0.5',
                )
              : 'flex min-h-9.5 min-w-0 max-w-full flex-wrap items-center gap-1.5 rounded-md border border-input bg-card p-1.5'
          }
        >
          {Icon && (
            <FilterButton
              {...{ Icon, id, open, listId, disabled, label }}
              active={selected.length > 0}
            />
          )}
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
          {!Icon && (
            <AddTrigger id={id} label={label} open={open} listId={listId} disabled={disabled} />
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
}: {
  Icon: LucideIcon;
  id: string | undefined;
  label: string;
  listId: string;
  open: boolean;
  disabled: boolean;
  active: boolean;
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
        className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-60 data-[active=true]:text-primary"
      >
        <Icon className="size-3.5" aria-hidden />
        {label}
        <ChevronDown className="size-3" aria-hidden />
      </button>
    </PopoverTrigger>
  );
}
