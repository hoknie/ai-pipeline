import { useTranslation } from 'react-i18next';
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
  const mode = model.value('mode');
  const consent = mode !== '' && mode !== 'off';
  return (
    <>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={consent}
          disabled={model.busy}
          onChange={(event) => model.edit('mode', event.target.checked ? 'proposals' : 'off')}
        />
        {text.consent}
      </label>
      <label>
        {text.mode}
        <select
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
      {Object.entries(policyGroups).map(([group, fields]) => (
        <fieldset key={group} className="grid gap-3 rounded border p-3">
          <legend>{labels[group as keyof typeof labels]}</legend>
          {fields.map((field) => (
            <PolicyField
              key={field}
              model={model}
              path={group === 'scope' ? field : `${group}.${field}`}
              labels={labels}
            />
          ))}
        </fieldset>
      ))}
      <Button disabled={model.busy} onClick={() => void model.save()}>
        {text.save}
      </Button>
      {model.saved ? <p role="status">{text.saved}</p> : null}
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
      <label htmlFor={`policy-${path}`}>{label}</label>
      {options ? (
        <select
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
        <input
          id={`policy-${path}`}
          type={numeric ? 'number' : 'text'}
          step="any"
          value={model.value(path)}
          disabled={model.busy}
          aria-invalid={!!error}
          aria-describedby={`policy-facts-${path}${error ? ` policy-error-${path}` : ''}`}
          placeholder={labels.inherited}
          onChange={(event) => model.edit(path, event.target.value)}
        />
      )}
      {['history_window', 'analysis_period', 'cooldown', 'timeout'].includes(field) ? (
        <span>{labels.seconds}</span>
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
    <div id={`policy-facts-${path}`} className="text-xs text-muted-foreground">
      <p>
        {labels.raw}: {raw === undefined ? labels.inherited : formatValue(raw)}
      </p>
      <p>
        {labels.effective}: {formatValue(effectiveValue(model.view, path))}
      </p>
      <p>
        {labels.origins}: {origins.join(', ') || '—'}
      </p>
      <Button
        variant="outline"
        disabled={model.busy || model.reset.includes(path)}
        onClick={() => model.inherit(path)}
        aria-label={`${labels.inherit}: ${path}`}
      >
        {labels.inherit}
      </Button>
    </div>
  );
}
