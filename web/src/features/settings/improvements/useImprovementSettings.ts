import { useEffect, useRef, useState } from 'react';
import type {
  ImprovementMode,
  ImprovementScope,
  ImprovementSettingsView,
} from '../../../../../src/feature/swarm-config/types/index.ts';
import type { ImprovementsApi } from '../../../shared/api/catalog/improvementsApi.ts';

function parseFields(fields: string, invalid: string): object {
  const extra: unknown = JSON.parse(fields);
  if (!extra || typeof extra !== 'object' || Array.isArray(extra) || 'mode' in extra) {
    throw new Error(invalid);
  }
  return extra;
}

function targetOf(scope: 'global' | 'project', repository: string | null): ImprovementScope | null {
  return scope === 'global'
    ? { level: 'global' }
    : repository
      ? { level: 'project', repository }
      : null;
}

function usePolicyLoad(
  api: ImprovementsApi,
  scope: 'global' | 'project',
  repository: string | null,
  load: (view: ImprovementSettingsView) => void,
  reset: () => void,
  fail: (failure: string) => void,
) {
  useEffect(() => {
    let active = true;
    reset();
    const target = targetOf(scope, repository);
    if (target)
      void api.improvementSettingsGet(target).then(
        (next) => {
          if (active) load(next);
        },
        (failure: unknown) => {
          if (active) fail(String(failure));
        },
      );
    return () => {
      active = false;
    };
  }, [api, scope, repository]);
}

function useSettingsContext(
  api: ImprovementsApi,
  scope: 'global' | 'project',
  repository: string | null,
) {
  const context = useRef({ api, scope, repository });
  if (
    context.current.api !== api ||
    context.current.scope !== scope ||
    context.current.repository !== repository
  ) {
    context.current = { api, scope, repository };
  }
  return context;
}

export function useImprovementSettings(
  api: ImprovementsApi,
  scope: 'global' | 'project',
  repository: string | null,
  invalid: string,
  onDirty?: (dirty: boolean) => void,
) {
  const [view, setView] = useState<ImprovementSettingsView | null>(null);
  const [consent, setConsent] = useState(false);
  const [mode, setMode] = useState<ImprovementMode>('off');
  const [fields, setFields] = useState('{}');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const context = useSettingsContext(api, scope, repository);
  const target = targetOf(scope, repository);
  function load(next: ImprovementSettingsView) {
    setView(next);
    setConsent(next.raw.mode !== undefined && next.raw.mode !== 'off');
    setMode(next.raw.mode ?? 'off');
    const { mode: _mode, ...fields } = next.raw;
    setFields(JSON.stringify(fields, null, 2));
  }
  usePolicyLoad(
    api,
    scope,
    repository,
    load,
    () => {
      setView(null);
      setError(null);
      setSaved(false);
      setBusy(false);
    },
    setError,
  );
  function dirty() {
    setSaved(false);
    onDirty?.(true);
  }
  async function save() {
    if (!target || !view) return;
    const savingContext = context.current;
    const isCurrent = () => context.current === savingContext;
    setError(null);
    setSaved(false);
    try {
      const extra = parseFields(fields, invalid);
      setBusy(true);
      const next = await api.improvementSettingsSet(
        target,
        { ...extra, mode: consent ? mode : 'off' },
        view.revision,
      );
      if (!isCurrent()) return;
      load(next);
      onDirty?.(false);
      setSaved(true);
    } catch (failure) {
      if (isCurrent()) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }
  return {
    view,
    consent,
    setConsent,
    mode,
    setMode,
    fields,
    setFields,
    error,
    busy,
    saved,
    target,
    dirty,
    save,
  };
}
