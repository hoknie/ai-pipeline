import { Check, ChevronDown, Plus, Tag, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '../../../../shared/lib/browser/cn.ts';
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '../../../../shared/ui/overlays/command.tsx';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../../../shared/ui/overlays/popover.tsx';

const tones = [
  'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  'bg-violet-500/15 text-violet-700 dark:text-violet-300',
  'bg-teal-500/15 text-teal-700 dark:text-teal-300',
  'bg-pink-500/15 text-pink-700 dark:text-pink-300',
  'bg-amber-500/15 text-amber-700 dark:text-amber-300',
];

export function ProjectTag({ name, children }: { name: string; children?: ReactNode }) {
  let hash = 0;
  for (const char of name.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium',
        tones[hash % tones.length],
      )}
    >
      <span className="truncate" title={name}>
        {name}
      </span>
      {children}
    </span>
  );
}

type Props = { values: string[]; choices: string[]; onChange: (next: string[]) => void };

function TagMenu({ values, choices, onChange }: Props) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const typed = query.trim();
  const key = typed.toLowerCase();
  const selected = new Set(values.map((value) => value.toLowerCase()));
  const all = [...values, ...choices.filter((tag) => !selected.has(tag.toLowerCase()))];
  const visible = all.filter((tag) => tag.toLowerCase().includes(key));
  const create = !!typed && !visible.some((tag) => tag.toLowerCase() === key);
  const invalid = typed.length > 64 || typed.includes(',') || values.length >= 64;
  const toggle = (tag: string) => {
    onChange(values.includes(tag) ? values.filter((value) => value !== tag) : [...values, tag]);
    setQuery('');
  };
  return (
    <Command shouldFilter={false} label={t('projects.tags')}>
      <CommandInput placeholder={t('tags.searchOrCreate')} value={query} onValueChange={setQuery} />
      <CommandList>
        {create && !invalid && (
          <CommandItem value={'new:' + typed} onSelect={() => toggle(typed)}>
            <Plus aria-hidden />
            <span className="truncate">{t('tags.create', { name: typed })}</span>
          </CommandItem>
        )}
        {visible.map((tag) => (
          <CommandItem
            key={tag}
            value={'tag:' + tag}
            disabled={!values.includes(tag) && values.length >= 64}
            onSelect={() => toggle(tag)}
          >
            <Check className={values.includes(tag) ? 'text-primary' : 'invisible'} aria-hidden />
            <ProjectTag name={tag} />
          </CommandItem>
        ))}
        {!invalid && <CommandEmpty>{t('tags.none')}</CommandEmpty>}
      </CommandList>
      {invalid && (
        <p role="alert" className="px-3 pb-2 text-xs text-muted-foreground">
          {t('projects.tagLimit')}
        </p>
      )}
    </Command>
  );
}

export function ProjectTags(props: Props) {
  const { t } = useTranslation();
  const { values, onChange } = props;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {values.map((tag) => (
        <ProjectTag key={tag} name={tag}>
          <button
            type="button"
            className="rounded p-0.5 hover:bg-current/15"
            aria-label={t('tags.remove', { name: tag })}
            onClick={() => onChange(values.filter((value) => value !== tag))}
          >
            <X className="size-3" aria-hidden />
          </button>
        </ProjectTag>
      ))}
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            id="project-tags"
            aria-label={t('projects.tags')}
            className="inline-flex items-center gap-1.5 rounded-md border border-dashed border-input px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Tag className="size-3.5" aria-hidden />
            {t('picker.add')}
            <ChevronDown className="size-3" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-80">
          <TagMenu {...props} />
        </PopoverContent>
      </Popover>
    </div>
  );
}
