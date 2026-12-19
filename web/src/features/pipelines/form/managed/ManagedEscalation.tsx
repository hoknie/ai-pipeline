import { useTranslation } from 'react-i18next';

import type { ConfigEditorResponse } from '../../../../shared/api/types.ts';
import type { SpecialistOption } from '../../../../shared/lib/specialistLabels.ts';
import { Button } from '../../../../shared/ui/forms/button.tsx';
import { Input } from '../../../../shared/ui/forms/input.tsx';
import { record, text } from '../steps/draft.ts';
import { numericDraft, runtimeIssue, strings } from './context.ts';

export function AssignmentIssue({ view, slug }: { view: ConfigEditorResponse; slug: string }) {
  const { t } = useTranslation();
  const issue = runtimeIssue(view, slug, {});
  return issue ? (
    <p className="text-sm" role="status">
      {issue.kind === 'pin'
        ? t('managedEditor.pin', { pin: issue.pin })
        : t('managedEditor.runtime')}
    </p>
  ) : null;
}

function EscalationBounds({
  value,
  onChange,
}: {
  value: Record<string, unknown>;
  onChange: (value: unknown) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid min-w-0 gap-2 sm:grid-cols-2">
      {(['maxPerUnit', 'maxPerStep'] as const).map((key) => (
        <label key={key} className="flex min-w-0 flex-col gap-1 text-sm">
          {t(`managedEditor.limits.${key}`)}
          <Input
            type="number"
            min={0}
            step={1}
            value={text(value[key])}
            onChange={(event) => onChange({ ...value, [key]: numericDraft(event.target.value) })}
          />
        </label>
      ))}
    </div>
  );
}

export function ManagedEscalation({
  value,
  onChange,
  view,
  options,
}: {
  value: unknown;
  onChange: (value: unknown) => void;
  view: ConfigEditorResponse;
  options: SpecialistOption[];
}) {
  const { t } = useTranslation();
  const settings = record(value);
  const candidates = strings(settings.candidates);
  const names = new Map(options.map((item) => [item.slug, item.label]));
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={value !== undefined}
          onChange={(event) =>
            onChange(
              event.target.checked ? { candidates: [], maxPerUnit: 1, maxPerStep: 1 } : undefined,
            )
          }
        />
        {t('managedEditor.escalation')}
      </label>
      {value !== undefined ? (
        <>
          <EscalationBounds value={settings} onChange={onChange} />
          <label className="flex min-w-0 flex-col gap-1 text-sm">
            {t('managedEditor.addCandidate')}
            <select
              className="min-w-0 max-w-full rounded-md border bg-background p-2"
              value=""
              onChange={(event) => {
                if (event.target.value)
                  onChange({ ...settings, candidates: [...candidates, event.target.value] });
              }}
            >
              <option value="">{t('managedEditor.chooseCandidate')}</option>
              {options
                .filter((item) => !candidates.includes(item.slug))
                .map((item) => (
                  <option key={item.slug} value={item.slug}>
                    {item.label}
                  </option>
                ))}
            </select>
          </label>
          <ol className="flex min-w-0 list-decimal flex-col gap-1 ps-5">
            {candidates.map((slug) => (
              <li className="min-w-0 break-words text-sm" key={slug}>
                {names.get(slug) ?? slug}{' '}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={t('managedEditor.removeCandidate', { name: names.get(slug) ?? slug })}
                  onClick={() =>
                    onChange({
                      ...settings,
                      candidates: candidates.filter((item) => item !== slug),
                    })
                  }
                >
                  {t('managedEditor.remove')}
                </Button>
                <AssignmentIssue view={view} slug={slug} />
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </div>
  );
}
