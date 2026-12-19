import { useEffect, useMemo, useState } from 'react';

import { ApiError } from '../../../../shared/api/api.ts';
import type { GroupView } from '../../../../shared/api/types.ts';
import type { ManagedScope } from '../../../../shared/api/runs/managedApi.ts';
import type { GroupScreenProps } from '../screen/types.ts';
import { attemptAt } from './evidence.ts';

type Observation = Awaited<ReturnType<GroupScreenProps['api']['runObservations']>>;

function matchesScope(result: Observation, scope: ManagedScope, selected: number | undefined) {
  return (
    result.runId === scope.runId &&
    result.group === scope.group &&
    (selected === undefined || result.attempt === selected) &&
    (!result.managed || result.managed.step === scope.step)
  );
}

function addressedStep({ openStep, openAttempt, row }: GroupScreenProps, view: GroupView | null) {
  const managed = view?.unitPlan?.stepId ?? view?.singleUnit?.stepId;
  const current =
    openAttempt === undefined && view?.cancelRoute === 'operator'
      ? (view.managedCancelStep ?? managed)
      : null;
  return openStep ?? current ?? row.step ?? view?.attempts.at(-1)?.stepId ?? managed;
}

function hasStepHint(view: GroupView | null, step: string | null | undefined) {
  return (
    !!step &&
    (view?.unitPlan?.stepId === step ||
      view?.singleUnit?.stepId === step ||
      (view?.cancelRoute === 'operator' && view.managedCancelStep === step))
  );
}

/** The group stream invalidates authorized reads. Each new scope/reconnect drops older replies. */
export function useManagedStep(
  props: GroupScreenProps,
  view: GroupView | null,
  groupFence: object | null,
) {
  const { api, runId, row, openStep, openAttempt, connection } = props;
  const [request, refresh] = useState(0);
  const group = row.slug;
  const step = addressedStep(props, view);
  const hint = hasStepHint(view, step);
  const targeted = openStep !== undefined && openStep !== null;
  const system = 'kind' in row;
  const selected =
    openAttempt === undefined
      ? undefined
      : attemptAt(view?.attempts ?? [], openStep, openAttempt)?.seq;
  // A hint and an explicit address can authorize the same scope; only a target change replaces it.
  const readable =
    !system && (openAttempt === undefined || selected !== undefined) && (hint || targeted);
  const scope = useMemo<ManagedScope | null>(
    () => (step && readable ? { runId, group, step } : null),
    [runId, group, step, readable],
  );
  const token = useMemo(
    () => ({ scope, api, view, request, connection, selected, groupFence }),
    [scope, api, view, request, connection, selected, groupFence],
  );
  const [loaded, setLoaded] = useState<
    | { token: typeof token; result: Observation }
    | { token: typeof token; error: 'denied' | 'readError' }
    | null
  >(null);
  useEffect(() => {
    if (!scope || !groupFence || connection === 'reconnecting') return;
    const controller = new AbortController();
    const target = selected === undefined ? scope : { ...scope, attempt: selected };
    void api.runObservations(target, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        setLoaded(
          matchesScope(result, scope, selected) ? { token, result } : { token, error: 'readError' },
        );
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setLoaded({
            token,
            error: error instanceof ApiError && error.status === 403 ? 'denied' : 'readError',
          });
      },
    );
    return () => controller.abort();
  }, [token, api, scope, groupFence, connection, selected]);
  const current = loaded?.token === token;
  const result =
    loaded?.token.scope === scope &&
    loaded.token.api === api &&
    loaded.token.selected === selected &&
    'result' in loaded
      ? loaded.result
      : null;
  const error = current && loaded && 'error' in loaded ? loaded.error : null;
  const managed = result?.managed ?? null;
  const revision = managed?.revision;
  const canCancel = managed?.actions.includes('cancel') ?? false;
  // Data can be re-read for a changed view without changing the authorized intent. Do not
  // revive an intent across a failure, a new connection/target, or a different grant or revision.
  const confirmationFence = useMemo(
    () => ({}),
    [scope, api, groupFence, connection, selected, revision, canCancel, request, error],
  );
  return {
    scope,
    confirmationFence,
    result,
    managed,
    stale: !current,
    loading: scope !== null && !current && (hint || openAttempt !== undefined || !!result?.managed),
    error: hint || openAttempt !== undefined || targeted ? error : null,
    refresh: () => refresh((n) => n + 1),
  };
}

export type ManagedRead = ReturnType<typeof useManagedStep>;
