import { useTranslation } from 'react-i18next';
import { RotateCcw } from 'lucide-react';
import { improvementCopy } from '../../../shared/i18n/locales/improvementExperience.ts';
import { Input } from '../../../shared/ui/forms/input.tsx';
import { selectTriggerClass } from '../../../shared/ui/forms/select.tsx';
import { Button } from '../../../shared/ui/forms/button.tsx';
import type { improvementLabels } from '../../../shared/i18n/locales/improvementPolicyModes.ts';
import type { useImprovementSettings } from './useImprovementSettings.ts';
import {
  effectiveValue,
  fieldValue,
  formatValue,
  listFields,
  policyGroups,
  textFields,
} from './policyFields.ts';
import { policyLabels } from '../../../shared/i18n/locales/improvementPolicy.ts';
import { RUNTIMES } from '../../specialists/index.ts';

type Model = ReturnType<typeof useImprovementSettings>;
type Text = (typeof improvementLabels)[keyof typeof improvementLabels];
export function PolicyForm({ model, text }: { model: Model; text: Text }) {
  const { i18n } = useTranslation();
  const labels = policyLabels(i18n.language.split('-')[0]!);
  const copy = improvementCopy(i18n.language);
  const mode = model.value('mode');
  const consent = mode !== '' && mode !== 'off';
  return (
    <>
      <div className="space-y-4 rounded-xl border bg-card p-5">
        <label className="flex items-start gap-3 font-medium">
          <input
            type="checkbox"
            className="mt-1 size-4 accent-primary"
            checked={consent}
            disabled={model.busy}
            onChange={(event) => model.edit('mode', event.target.checked ? 'proposals' : 'off')}
          />
          {text.consent}
        </label>
        <p className="text-sm leading-relaxed text-muted-foreground">{copy.consentHint}</p>
        <label className="grid max-w-sm gap-2 text-sm font-medium">
          {text.mode}
          <select
            className={selectTriggerClass}
            value={mode || 'off'}
            disabled={model.busy || !consent}
            onChange={(event) => model.edit('mode', event.target.value)}
          >
            <option value="off">{text.off}</option>
            <option value="proposals">{text.proposals}</option>
            <option value="automatic_probes">{text.automatic_probes}</option>
          </select>
        </label>
        <FieldFacts model={model} path="mode" labels={labels} />
      </div>
      {Object.entries(policyGroups).map(([group, fields]) => (
        <details
          key={group}
          className="rounded-xl border bg-card"
          aria-label={labels[group as keyof typeof labels]}
          open={group === 'scope' || !!model.error}
        >
          <summary className="cursor-pointer px-5 py-4 marker:text-muted-foreground">
            <span className="font-semibold">{labels[group as keyof typeof labels]}</span>
            <p className="mt-1 text-sm text-muted-foreground">
              {
                copy[
                  `${group}Hint` as 'scopeHint' | 'analysisHint' | 'generationHint' | 'probesHint'
                ]
              }
            </p>
          </summary>
          <div className="grid gap-x-6 gap-y-5 border-t p-5 sm:grid-cols-2">
            {fields.map((field) => (
              <PolicyField
                key={field}
                model={model}
                path={group === 'scope' ? field : `${group}.${field}`}
                labels={labels}
              />
            ))}
          </div>
        </details>
      ))}
      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4 shadow-sm">
        <p className="text-xs text-muted-foreground">{copy.draft}</p>
        <Button disabled={model.busy} onClick={() => void model.save()}>
          {text.save}
        </Button>
        {model.saved ? <p role="status">{text.saved}</p> : null}
      </div>
    </>
  );
}

function PolicyField({
  model,
  path,
  labels,
}: {
  model: Model;
  path: string;
  labels: ReturnType<typeof policyLabels>;
}) {
  const field = path.split('.').at(-1)!;
  const label = labels[field as keyof typeof labels];
  const options = path === 'agent' ? RUNTIMES : null;
  const error =
    model.error &&
    new RegExp(`(?:^|[.\\s])${path.replaceAll('.', '\\.')}(:|\\[|(?=\\s|$))`).test(model.error)
      ? model.error
      : null;
  const numeric = !listFields.has(path) && !textFields.has(path);
  return (
    <div className="flex flex-col gap-1">
      <label className="text-sm font-medium" htmlFor={`policy-${path}`}>
        {label}
      </label>
      {options ? (
        <select
          className={selectTriggerClass}
          id={`policy-${path}`}
          value={model.value(path)}
          disabled={model.busy}
          aria-invalid={!!error}
          aria-describedby={`policy-facts-${path}${error ? ` policy-error-${path}` : ''}`}
          onChange={(event) => model.edit(path, event.target.value)}
        >
          <option value="" disabled>
            {labels.inherited}
          </option>
          {options.map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      ) : (
        <Input
          id={`policy-${path}`}
          type={numeric ? 'number' : 'text'}
          step="any"
          value={model.value(path)}
          disabled={model.busy}
          aria-invalid={!!error}
          aria-describedby={`policy-facts-${path}${error ? ` policy-error-${path}` : ''}`}
          placeholder={formatValue(effectiveValue(model.view!, path))}
          onChange={(event) => model.edit(path, event.target.value)}
        />
      )}
      {['history_window', 'analysis_period', 'cooldown', 'timeout'].includes(field) ? (
        <span className="text-xs text-muted-foreground">{labels.seconds}</span>
      ) : null}
      {error ? (
        <p id={`policy-error-${path}`} role="alert" className="whitespace-pre-wrap">
          {error}
        </p>
      ) : null}
      <FieldFacts model={model} path={path} labels={labels} />
    </div>
  );
}

function FieldFacts({
  model,
  path,
  labels,
}: {
  model: Model;
  path: string;
  labels: ReturnType<typeof policyLabels>;
}) {
  if (!model.view) return null;
  const origins = model.view.origins[path] ?? [];
  const raw = fieldValue(model.view.raw, path);
  return (
    <div id={`policy-facts-${path}`} className="space-y-1 text-xs text-muted-foreground">
      <div className="flex items-center justify-between gap-2">
        <p>
          {labels.effective}: {formatValue(effectiveValue(model.view, path))}
        </p>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 shrink-0"
          title={labels.inherit}
          disabled={model.busy || model.reset.includes(path)}
          onClick={() => model.inherit(path)}
          aria-label={`${labels.inherit}: ${path}`}
        >
          <RotateCcw className="size-3.5" />
        </Button>
      </div>
      <details>
        <summary className="cursor-pointer hover:text-foreground">{labels.origins}</summary>
        <div className="mt-2 space-y-1 border-l-2 pl-3">
          <p>
            {labels.raw}: {raw === undefined ? labels.inherited : formatValue(raw)}
          </p>
          <p>
            {labels.origins}: {origins.join(', ') || '—'}
          </p>
        </div>
      </details>
    </div>
  );
}
