import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Api } from '../../../../shared/api/api.ts';
import { Input } from '../../../../shared/ui/forms/input.tsx';
import { Label } from '../../../../shared/ui/forms/label.tsx';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../../shared/ui/forms/select.tsx';
import type { FormState } from '../TaskFields.tsx';
import { useBranchOptions } from './useBranchOptions.ts';

function selection(value: string): FormState['effective']['deliveryBranch'] {
  return value === 'auto'
    ? null
    : value === 'create'
      ? { name: '', strategy: 'create' }
      : { name: value.slice(7), strategy: 'existing' };
}

export function BranchField({
  state,
  api,
  repository,
  validation,
}: {
  state: FormState;
  api: Api | undefined;
  repository: string | null;
  validation: 'valid' | 'pending' | 'invalid';
}) {
  const { t } = useTranslation();
  const { results, error } = useBranchOptions(api, repository);
  const chosen = state.effective.deliveryBranch;
  const [initialized, setInitialized] = useState(state.idPrefix !== 'new' || !!chosen);
  useEffect(() => {
    if (initialized || results === null) return;
    setInitialized(true);
    const name = ['main', 'master'].find((name) => results.includes(name));
    if (!chosen && name) state.change({ deliveryBranch: { name, strategy: 'existing' } });
    state.onBranchReady?.();
  }, [results, chosen, state.change, initialized]);
  const names = [
    ...new Set([...(results ?? []), ...(chosen?.strategy === 'existing' ? [chosen.name] : [])]),
  ];
  const value =
    chosen?.strategy === 'existing'
      ? `branch:${chosen.name}`
      : (chosen?.strategy ?? (initialized ? 'auto' : ''));
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={`${state.idPrefix}-delivery-branch`}>{t('queue.form.deliveryBranch')}</Label>
      <Select
        value={value}
        onValueChange={(value) => {
          setInitialized(true);
          state.change({ deliveryBranch: selection(value) });
          state.onBranchReady?.();
        }}
      >
        <SelectTrigger id={`${state.idPrefix}-delivery-branch`}>
          <SelectValue placeholder={t('queue.form.branchChecking')} />
        </SelectTrigger>
        <SelectContent>
          {names.map((name) => (
            <SelectItem key={name} value={`branch:${name}`}>
              {name}
            </SelectItem>
          ))}
          <SelectItem value="auto">{t('queue.form.branchAuto')}</SelectItem>
          <SelectItem value="create">{t('queue.form.branchNew')}</SelectItem>
        </SelectContent>
      </Select>
      {chosen?.strategy === 'existing' ? (
        <p className="text-xs text-muted-foreground">{t('queue.form.branchSafety')}</p>
      ) : null}
      {chosen?.strategy === 'create' ? (
        <>
          <Label htmlFor={`${state.idPrefix}-new-branch`}>{t('queue.form.branchName')}</Label>
          <Input
            id={`${state.idPrefix}-new-branch`}
            value={chosen.name}
            maxLength={256}
            onChange={(event) =>
              state.change({ deliveryBranch: { name: event.target.value, strategy: 'create' } })
            }
          />
        </>
      ) : null}
      {chosen && validation !== 'valid' ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t(validation === 'pending' ? 'queue.form.branchChecking' : 'queue.form.branchInvalid')}
        </p>
      ) : null}
      {error ? <p role="alert">{t('queue.form.branchSearchError')}</p> : null}
    </div>
  );
}
