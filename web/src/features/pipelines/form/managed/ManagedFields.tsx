import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import type { FieldError } from '../../../../shared/api/types.ts';
import { Input } from '../../../../shared/ui/forms/input.tsx';
import { Textarea } from '../../../../shared/ui/forms/textarea.tsx';
import { record, text } from '../steps/draft.ts';
import { defaultLimits, numericDraft, strings, type catalogOf } from './context.ts';

type Catalog = NonNullable<ReturnType<typeof catalogOf>>;

export function ManagedCatalog({
  catalog,
  selected,
  onChange,
}: {
  catalog: Catalog | null;
  selected: string[];
  onChange: (value: string[]) => void;
}) {
  const { t } = useTranslation();
  const target = catalog?.target ?? [];
  const missing = selected.filter((id) => !target.some((row) => row.id === id));
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
      <fieldset className="min-w-0">
        <legend className="text-sm font-medium">{t('managedEditor.target')}</legend>
        {!target.length ? (
          <p className="text-sm" role="status">
            {t('managedEditor.noTarget')}
          </p>
        ) : null}
        {[
          ...target,
          ...missing.map((id) => ({ id, label: t('managedEditor.missingCheck', { id }) })),
        ].map((row) => (
          <label key={row.id} className="flex min-w-0 items-start gap-2 text-sm">
            <input
              className="mt-1"
              type="checkbox"
              checked={selected.includes(row.id)}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? [...selected, row.id]
                    : selected.filter((id) => id !== row.id),
                )
              }
            />
            <span className="min-w-0 break-all">{row.label}</span>
          </label>
        ))}
      </fieldset>
      <div className="min-w-0 text-sm">
        <p className="font-medium">{t('managedEditor.final')}</p>
        {catalog?.final.length ? (
          <ul className="min-w-0 break-all">
            {catalog.final.map((row) => (
              <li key={row.id}>{row.label}</li>
            ))}
          </ul>
        ) : (
          <p role="status">{t('managedEditor.noFinal')}</p>
        )}
      </div>
    </div>
  );
}

export function ManagedCriteria({
  value,
  onChange,
}: {
  value: unknown;
  onChange: (value: string[]) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm">
      {t('managedEditor.criteria')}
      <Textarea
        rows={3}
        value={strings(value).join('\n')}
        aria-describedby={id}
        onChange={(event) => onChange(event.target.value.split('\n'))}
      />
      <span id={id} className="text-muted-foreground">
        {t('managedEditor.criteriaHint')}
      </span>
    </label>
  );
}

export function ManagedBudget({
  value,
  onChange,
  errors,
}: {
  value: unknown;
  onChange: (value: unknown) => void;
  errors: FieldError[];
}) {
  const { t } = useTranslation();
  const id = useId();
  const limits = record(value);
  return (
    <fieldset className="grid min-w-0 gap-2 sm:grid-cols-2">
      <legend className="text-sm font-medium">{t('managedEditor.budget')}</legend>
      {(Object.keys(defaultLimits) as Array<keyof typeof defaultLimits>).map((key) => {
        const issues = errors.filter((error) => error.path.endsWith(`.limits.${key}`));
        const hint = issues.length > 0 ? `${id}-${key}` : undefined;
        return (
          <div key={key} className="min-w-0">
            <label className="flex min-w-0 flex-col gap-1 text-sm">
              {t(`managedEditor.limits.${key}`)}
              <Input
                type="number"
                min={0}
                step={1}
                aria-invalid={!!hint}
                aria-describedby={hint}
                value={text(limits[key])}
                onChange={(event) =>
                  onChange({ ...limits, [key]: numericDraft(event.target.value) })
                }
              />
            </label>
            {hint && (
              <p id={hint} className="break-words text-sm text-destructive" role="alert">
                {issues.map((issue) => issue.message).join(' ')}
              </p>
            )}
          </div>
        );
      })}
    </fieldset>
  );
}
