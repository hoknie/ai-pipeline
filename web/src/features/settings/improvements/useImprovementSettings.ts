import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type {
  ImprovementScope,
  ImprovementSettingsView,
} from '../../../../../src/feature/swarm-config/types/index.ts';
import type { ImprovementsApi } from '../../../shared/api/catalog/improvementsApi.ts';
import { ImprovementSettingsRefreshError } from '../../../shared/api/catalog/improvementsApi.ts';
import { ApiError } from '../../../shared/api/http.ts';
import { improvementUpdates } from '../../../shared/api/live/improvements.ts';
import { buildPatch, fieldValue, formatValue } from './policyFields.ts';
import { useSettingsContext } from './useSettingsContext.ts';

function targetOf(scope: 'global' | 'project', repository: string | null): ImprovementScope | null {
  return scope === 'global'
    ? { level: 'global' }
    : repository
      ? { level: 'project', repository }
      : null;
}

export function useImprovementSettings(
  api: ImprovementsApi,
  scope: 'global' | 'project',
  repository: string | null,
  invalid: string,
  onDirty?: (dirty: boolean) => void,
) {
  const [view, setView] = useState<ImprovementSettingsView | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [reset, setReset] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const dirtyRef = useRef(false);
  const errorSource = useRef<'read' | 'write' | null>(null);
  const refreshPending = useRef(false);
  const context = useSettingsContext(api, `${scope}:${reloadKey}`, repository);
  const epoch = useRef(0);
  const target = targetOf(scope, repository);
  const state = {
    api,
    target,
    view,
    edits,
    reset,
    invalid,
    context,
    setView,
    setEdits,
    setReset,
    setError,
    setBusy,
    setSaved,
    dirtyRef,
    epoch,
    errorSource,
    refreshPending,
    onDirty,
  };
  const actions = usePolicyActions(state);
  usePolicyRead(state, scope, repository, reloadKey);
  function edit(path: string, value: string) {
    dirtyRef.current = true;
    setSaved(false);
    onDirty?.(true);
    setEdits((previous) => ({ ...previous, [path]: value }));
    setReset((previous) => previous.filter((key) => key !== path));
  }
  function inherit(path: string) {
    dirtyRef.current = true;
    setSaved(false);
    onDirty?.(true);
    setEdits((previous) => {
      const next = { ...previous };
      delete next[path];
      return next;
    });
    setReset((previous) => [...new Set([...previous, path])]);
  }
  const value = (path: string) =>
    edits[path] ??
    (reset.includes(path) ? '' : formatValue(fieldValue(view?.raw, path)).replace(/^—$/, ''));
  return {
    view,
    error,
    refreshFailed: refreshPending.current,
    busy,
    saved,
    target,
    edit,
    inherit,
    value,
    reset,
    save: actions,
    reload: () => setReloadKey((key) => key + 1),
  };
}

type ActionState = {
  api: ImprovementsApi;
  target: ImprovementScope | null;
  view: ImprovementSettingsView | null;
  edits: Record<string, string>;
  reset: string[];
  invalid: string;
  context: ReturnType<typeof useSettingsContext>;
  setView: Dispatch<SetStateAction<ImprovementSettingsView | null>>;
  setEdits: Dispatch<SetStateAction<Record<string, string>>>;
  setReset: Dispatch<SetStateAction<string[]>>;
  setError: (value: string | null) => void;
  setBusy: (value: boolean) => void;
  setSaved: (value: boolean) => void;
  dirtyRef: { current: boolean };
  epoch: { current: number };
  errorSource: { current: 'read' | 'write' | null };
  refreshPending: { current: boolean };
  onDirty?: (dirty: boolean) => void;
};

function usePolicyRead(
  state: ActionState,
  scope: 'global' | 'project',
  repository: string | null,
  reloadKey: number,
) {
  const {
    api,
    dirtyRef,
    epoch,
    setView,
    setEdits,
    setReset,
    setError,
    setSaved,
    setBusy,
    onDirty,
  } = state;
  useEffect(() => {
    let active = true;
    let inFlight = false;
    let queued = false;
    dirtyRef.current = false;
    setView(null);
    setEdits({});
    setReset([]);
    setError(null);
    state.errorSource.current = null;
    state.refreshPending.current = false;
    setSaved(false);
    setBusy(false);
    onDirty?.(false);
    const target = targetOf(scope, repository);
    const read = () => {
      if (!active || !target) return;
      if (inFlight) {
        queued = true;
        return;
      }
      inFlight = true;
      const readingEpoch = epoch.current;
      void api
        .improvementSettingsGet(target)
        .then(
          (next) => {
            if (active && readingEpoch === epoch.current) applyPolicyRead(state, next);
          },
          (failure: unknown) => {
            if (active && readingEpoch === epoch.current) applyPolicyReadFailure(state, failure);
          },
        )
        .finally(() => {
          inFlight = false;
          if (queued) {
            queued = false;
            read();
          }
        });
    };
    read();
    const unsubscribe = improvementUpdates.subscribe(read);
    const timer = setInterval(read, 10_000);
    return () => {
      active = false;
      state.context.current = { ...state.context.current };
      unsubscribe();
      clearInterval(timer);
    };
  }, [api, scope, repository, reloadKey]);
}
function applyPolicyReadFailure(state: ActionState, failure: unknown) {
  if (denied(failure)) {
    state.setView(null);
    state.setSaved(false);
  } else if (state.errorSource.current === 'write') return;
  state.errorSource.current = 'read';
  state.setError(String(failure));
}
function applyPolicyRead(state: ActionState, next: ImprovementSettingsView) {
  const recovering = state.refreshPending.current;
  if (state.errorSource.current === 'read') {
    state.setError(null);
    state.errorSource.current = null;
  }
  if (state.refreshPending.current) {
    state.refreshPending.current = false;
    state.setSaved(!state.dirtyRef.current);
  }
  state.setView((previous) =>
    state.dirtyRef.current && previous && !recovering
      ? {
          ...previous,
          quotas: next.quotas,
          effective: next.effective,
          reason: next.reason,
          origins: next.origins,
        }
      : next,
  );
}
function usePolicyActions(state: ActionState) {
  return async function save() {
    const { target, view, context } = state;
    if (!target || !view) return;
    const savingContext = context.current;
    const current = () => savingContext === context.current;
    state.epoch.current++;
    const hasDraft = Object.keys(state.edits).length > 0 || state.reset.length > 0;
    state.dirtyRef.current = !state.refreshPending.current || hasDraft;
    state.setError(null);
    state.errorSource.current = null;
    state.setSaved(false);
    state.setBusy(true);
    let confirmed = false;
    const onConfirmed = () => {
      if (!current()) return;
      confirmed = true;
      state.epoch.current++;
      state.refreshPending.current = true;
      state.setEdits({});
      state.setReset([]);
      state.dirtyRef.current = false;
      state.onDirty?.(false);
    };
    try {
      let base = view;
      const recovering = state.refreshPending.current;
      if (recovering) {
        base = await state.api.improvementSettingsGet(target);
        if (!current()) return;
        applyPolicyRead(state, base);
      }
      const next =
        recovering && !hasDraft
          ? base
          : await state.api.improvementSettingsSet(
              target,
              buildPatch(state.edits, state.invalid),
              base.revision,
              state.reset.length ? state.reset : undefined,
              onConfirmed,
            );
      if (!current()) return;
      state.epoch.current++;
      state.setView(next);
      state.refreshPending.current = false;
      state.setEdits({});
      state.setReset([]);
      state.dirtyRef.current = false;
      state.onDirty?.(false);
      state.setSaved(true);
      improvementUpdates.invalidate();
    } catch (failure) {
      if (!current()) return;
      if (denied(failure)) {
        state.epoch.current++;
        state.setView(null);
        state.setSaved(false);
      } else if (
        confirmed &&
        !state.refreshPending.current &&
        failure instanceof ImprovementSettingsRefreshError
      ) {
        // A live read already recovered the confirmed write while the adapter was refreshing.
        return;
      }
      if (failure instanceof ImprovementSettingsRefreshError || state.refreshPending.current) {
        if (failure instanceof ImprovementSettingsRefreshError && !confirmed) onConfirmed();
        state.refreshPending.current = true;
        state.errorSource.current = 'read';
      } else state.errorSource.current = 'write';
      state.setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (current()) state.setBusy(false);
    }
  };
}

function denied(failure: unknown): boolean {
  if (failure instanceof ImprovementSettingsRefreshError) return denied(failure.cause);
  return failure instanceof ApiError && [401, 403, 404].includes(failure.status);
}
