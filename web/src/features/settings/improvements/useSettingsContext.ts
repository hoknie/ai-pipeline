import { useRef } from 'react';
import type { ImprovementsApi } from '../../../shared/api/catalog/improvementsApi.ts';

/** Invalidate pending actions when the settings target or reload generation changes. */
export function useSettingsContext(api: ImprovementsApi, scope: string, repository: string | null) {
  const context = useRef({ api, scope, repository });
  if (
    context.current.api !== api ||
    context.current.scope !== scope ||
    context.current.repository !== repository
  )
    context.current = { api, scope, repository };
  return context;
}
