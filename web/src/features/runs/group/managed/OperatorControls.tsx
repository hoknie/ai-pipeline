import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type {
  ManagedAction,
  ManagedStepView,
} from '../../../../../../src/feature/runs/types/index.ts';
import { Button } from '../../../../shared/ui/forms/button.tsx';
import {
  type Command,
  type OperatorTarget,
  useOperatorSubmission,
} from './useOperatorSubmission.ts';

type DetailAction = Extract<ManagedAction, 'rerun' | 'strategy'>;

function DetailFields({
  managed,
  currentAttempt,
  action,
  disabled,
  submit,
}: {
  managed: ManagedStepView;
  currentAttempt: number | null;
  action: DetailAction;
  disabled: boolean;
  submit: (command: Command) => void;
}) {
  const { t } = useTranslation();
  const [receipt, setReceipt] = useState('');
  const [reason, setReason] = useState('');
  const choices = managed.checks.filter(
    (check) => check.attempt === currentAttempt && check.rerunnable,
  );
  const valid =
    reason.trim() !== '' &&
    (action === 'strategy'
      ? !!managed.planRevision
      : choices.some((check) => check.id === receipt));
  return (
    <form
      className="grid max-w-xl gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || disabled) return;
        if (action === 'rerun') submit({ action, previousReceipt: receipt, reason: reason.trim() });
        else if (managed.planRevision)
          submit({ action, parentRevision: managed.planRevision, reason: reason.trim() });
      }}
    >
      {action === 'rerun' ? (
        <label className="grid min-w-0 gap-1 text-sm">
          {t('managedRun.receipt')}
          <select
            className="w-full min-w-0 rounded border bg-background p-2"
            value={receipt}
            disabled={disabled}
            required
            onChange={(event) => setReceipt(event.target.value)}
          >
            <option value="">{t('managedRun.chooseReceipt')}</option>
            {choices.map((check) => (
              <option key={check.id} value={check.id}>
                {t('managedRun.artifactTitle', { check: check.checkId, seq: check.attempt })}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="grid gap-1 text-sm">
        {t('managedRun.reasonRequired')}
        <textarea
          className="min-w-0 rounded border bg-background p-2"
          required
          disabled={disabled}
          rows={2}
          maxLength={1000}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <Button className="justify-self-start" size="sm" type="submit" disabled={!valid || disabled}>
        {t(`managedRun.action.${action}`)}
      </Button>
    </form>
  );
}

export function OperatorControls(target: OperatorTarget) {
  const { t } = useTranslation();
  const { managed, stale } = target;
  const [detail, setDetail] = useState<DetailAction | null>(null);
  const { status, submit } = useOperatorSubmission(target, () => setDetail(null));
  const disabled = stale || status === 'pending';
  if (!managed.actions.length && !status) return null;
  return (
    <div className="grid min-w-0 gap-2">
      <h4 className="text-sm font-medium">{t('managedRun.actionsTitle')}</h4>
      <div className="flex flex-wrap gap-2">
        {managed.actions.map((action) => {
          const isDetail = action === 'rerun' || action === 'strategy';
          return (
            <Button
              type="button"
              key={action}
              size="sm"
              variant="outline"
              disabled={disabled}
              aria-expanded={isDetail ? detail === action : undefined}
              onClick={() => {
                if (isDetail) setDetail(detail === action ? null : action);
                else void submit({ action });
              }}
            >
              {t(`managedRun.action.${action}`)}
            </Button>
          );
        })}
      </div>
      {detail && managed.actions.includes(detail) ? (
        <DetailFields
          key={detail}
          managed={managed}
          currentAttempt={target.currentAttempt}
          action={detail}
          disabled={disabled}
          submit={(command) => void submit(command)}
        />
      ) : null}
      {stale || status === 'pending' || status === 'confirmed' ? (
        <p role="status" className="text-sm">
          {t(`managedRun.${status === 'pending' ? 'pending' : stale ? 'stale' : 'confirmed'}`)}
        </p>
      ) : null}
      {status === 'commandError' || status === 'denied' || status === 'cancelExpired' ? (
        <p role="alert" className="text-sm">
          {t(`managedRun.${status}`)}
        </p>
      ) : null}
    </div>
  );
}
