import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import type { ConfigEditorResponse, FieldError, WriteLevel } from '../../../../shared/api/types.ts';
import type { SpecialistOption } from '../../../../shared/lib/specialistLabels.ts';
import { Switch } from '../../../../shared/ui/forms/switch.tsx';
import { record } from '../steps/draft.ts';
import type { OverrideDraft } from '../variants/variantDraft.ts';
import { activated, defaultLimits, runtimeIssue, strings, type catalogOf } from './context.ts';
import { ManagedEscalation } from './ManagedEscalation.tsx';
import { ManagedBudget, ManagedCatalog, ManagedCriteria } from './ManagedFields.tsx';

interface Props {
  value: unknown;
  inherited?: unknown;
  variant?: boolean;
  level: WriteLevel;
  view: ConfigEditorResponse;
  catalog: ReturnType<typeof catalogOf>;
  specialist: string;
  options: SpecialistOption[];
  override?: OverrideDraft;
  skipped?: boolean;
  disabled: boolean;
  errors: FieldError[];
  onChange: (value: unknown) => void;
}

function TemplateMode({
  value,
  inherited,
  variant,
  disabled,
  onChange,
}: Pick<Props, 'value' | 'inherited' | 'variant' | 'disabled' | 'onChange'>) {
  const { t } = useTranslation();
  const id = useId();
  return variant ? (
    <label className="flex min-w-0 flex-col gap-1 text-sm">
      {t('managedEditor.mode')}
      <select
        className="min-w-0 max-w-full rounded-md border bg-background p-2"
        disabled={disabled}
        value={value === undefined ? 'inherit' : value === false ? 'off' : 'units'}
        onChange={(event) =>
          onChange(
            event.target.value === 'inherit'
              ? undefined
              : event.target.value === 'off'
                ? false
                : activated(inherited),
          )
        }
      >
        <option value="inherit">{t('managedEditor.inherit')}</option>
        <option value="off">{t('managedEditor.off')}</option>
        <option value="units">{t('managedEditor.units')}</option>
      </select>
    </label>
  ) : (
    <label className="flex min-w-0 items-center gap-2 text-sm" htmlFor={id}>
      <Switch
        id={id}
        checked={value !== undefined && value !== false}
        disabled={disabled}
        onCheckedChange={(on) => onChange(on ? activated(undefined) : undefined)}
      />
      {t('managedEditor.mode')}
    </label>
  );
}

function TemplateFields({
  props,
  effective,
  inherited,
}: {
  props: Props;
  effective: unknown;
  inherited: boolean;
}) {
  const { t } = useTranslation();
  const policy = record(effective);
  const patch = (key: string, value: unknown) => {
    const next = { ...policy, [key]: value };
    if (value === undefined) delete next[key];
    props.onChange(next);
  };
  return (
    <fieldset disabled={props.disabled || inherited} className="flex min-w-0 flex-col gap-3">
      <ManagedCatalog
        catalog={props.catalog}
        selected={strings(policy.targetChecks)}
        onChange={(checks) => patch('targetChecks', checks)}
      />
      <ManagedCriteria
        value={policy.criteria}
        onChange={(criteria) => patch('criteria', criteria)}
      />
      <ManagedBudget
        value={policy.limits}
        onChange={(limits) => patch('limits', limits)}
        errors={props.errors}
      />
      <ManagedEscalation
        value={policy.escalation}
        onChange={(escalation) => patch('escalation', escalation)}
        view={props.view}
        options={props.options}
      />
      <p className="text-sm text-muted-foreground">{t('managedEditor.controls')}</p>
    </fieldset>
  );
}

export function ManagedStep(props: Props) {
  const { t } = useTranslation();
  if (
    !props.catalog &&
    props.value === undefined &&
    props.inherited === undefined &&
    !props.errors.length
  )
    return null;
  const inherited = Boolean(props.variant && props.value === undefined);
  const effective = inherited ? props.inherited : props.value;
  const enabled = effective !== undefined && effective !== false;
  const source = props.variant && !inherited ? 'variant' : props.level;
  const issue = enabled ? runtimeIssue(props.view, props.specialist, props.override ?? {}) : null;
  return (
    <section
      aria-label={t('managedEditor.mode')}
      className="flex min-w-0 flex-col gap-2 rounded-md border p-3"
    >
      <TemplateMode {...props} />
      <p className="text-sm text-muted-foreground">
        {t('managedEditor.effective', {
          mode: t(enabled ? 'managedEditor.units' : 'managedEditor.off'),
          source: t(`managedEditor.source.${source}`),
        })}
      </p>
      {issue ? (
        <p className="text-sm" role="status">
          {issue.kind === 'pin'
            ? t('managedEditor.pin', { pin: issue.pin })
            : t('managedEditor.runtime')}
        </p>
      ) : null}
      {enabled && (
        <p className="text-sm text-muted-foreground">{t('managedEditor.finalBackend')}</p>
      )}
      {enabled && props.skipped ? (
        <p className="text-sm" role="status">
          {t('managedEditor.skipped')}
        </p>
      ) : null}
      {props.errors
        .filter(
          (error) =>
            !enabled ||
            !Object.keys(defaultLimits).some((key) => error.path.endsWith(`.limits.${key}`)),
        )
        .map((error) => (
          <p
            className="break-words text-sm text-destructive"
            role="alert"
            key={`${error.path}:${error.message}`}
          >
            {error.message}
          </p>
        ))}
      {enabled ? (
        <TemplateFields props={props} effective={effective} inherited={inherited} />
      ) : null}
    </section>
  );
}
