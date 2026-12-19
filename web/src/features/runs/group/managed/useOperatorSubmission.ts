import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ManagedStepView } from '../../../../../../src/feature/runs/types/index.ts';
import { ApiError, type Api } from '../../../../shared/api/api.ts';
import type { ManagedScope, OperatorRequest } from '../../../../shared/api/runs/managedApi.ts';
import { useConfirm } from '../../../../shared/ui/overlays/confirm.tsx';

export type Command =
  | { action: 'pause' | 'continue' | 'cancel' }
  | { action: 'rerun'; previousReceipt: string; reason: string }
  | { action: 'strategy'; parentRevision: string; reason: string };

export interface OperatorTarget {
  api: Api;
  scope: ManagedScope;
  managed: ManagedStepView;
  currentAttempt: number | null;
  confirmationFence: object;
  confirmationSignal: () => AbortSignal;
  stale: boolean;
  refresh: () => void;
}

const commandKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

export function useOperatorSubmission(target: OperatorTarget, onConfirmed: () => void) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const [status, setStatus] = useState<
    'pending' | 'commandError' | 'confirmed' | 'denied' | 'cancelExpired' | null
  >(null);
  const busy = useRef(false);
  const current = useRef<OperatorTarget | null>(null);
  useLayoutEffect(() => {
    current.current = target;
    return () => {
      current.current = null;
    };
  }, [target]);
  const { api, scope, managed } = target;
  const sameTarget = () => current.current?.api === api && current.current.scope === scope;
  const allowed = (command: Command) => {
    const latest = current.current;
    return (
      latest &&
      sameTarget() &&
      latest.confirmationFence === target.confirmationFence &&
      !latest.stale &&
      latest.managed.revision === managed.revision &&
      latest.managed.actions.includes(command.action)
    );
  };
  const submit = async (command: Command) => {
    if (busy.current || !allowed(command)) return;
    busy.current = true;
    let sent = false;
    try {
      if (
        command.action === 'cancel' &&
        !(await confirm({
          title: t('managedRun.action.cancel'),
          description: t('managedRun.cancelPrompt'),
          destructive: true,
          signal: target.confirmationSignal(),
        }))
      )
        return;
      if (!allowed(command)) {
        if (command.action === 'cancel' && sameTarget()) setStatus('cancelExpired');
        return;
      }
      const request = {
        ...scope,
        ...command,
        key: commandKey(),
        expectedRevision: managed.revision,
      } satisfies OperatorRequest;
      setStatus('pending');
      sent = true;
      const ack = await api.runOperator(request);
      if (!sameTarget()) return;
      if (
        ack.runId !== scope.runId ||
        ack.group !== scope.group ||
        ack.step !== scope.step ||
        ack.action !== command.action ||
        !Number.isSafeInteger(ack.revision) ||
        ack.revision <= managed.revision
      ) {
        setStatus('commandError');
        return;
      }
      onConfirmed();
      setStatus('confirmed');
    } catch (error) {
      if (sameTarget())
        setStatus(error instanceof ApiError && error.status === 403 ? 'denied' : 'commandError');
    } finally {
      busy.current = false;
      if (sent && sameTarget()) current.current?.refresh();
    }
  };
  return { status, submit };
}
