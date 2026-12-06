import type {
  ImprovementScope,
  ImprovementSettings,
  ImprovementSettingsView,
} from '../../../../../src/feature/swarm-config/types/index.ts';
import { call, json } from '../http.ts';
import type { ConfigEditResult } from '../types.ts';
import { improvementResearchApi, type ImprovementResearchApi } from './improvementResearchApi.ts';
import {
  improvementDecisionsApi,
  type ImprovementDecisionsApi,
} from './improvementDecisionsApi.ts';

/** The write succeeded; only refreshing its authoritative view needs retrying. */
export class ImprovementSettingsRefreshError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

export interface ImprovementsApi extends ImprovementDecisionsApi, ImprovementResearchApi {
  improvementSettingsGet(scope: ImprovementScope): Promise<ImprovementSettingsView>;
  improvementSettingsSet(
    scope: ImprovementScope,
    patch: ImprovementSettings,
    expectedRevision: string,
    reset?: string[],
    onConfirmed?: () => void,
  ): Promise<ImprovementSettingsView>;
}

export function improvementsApi(): ImprovementsApi {
  const get = (target: ImprovementScope): Promise<ImprovementSettingsView> => {
    const { level, ...rest } = target;
    const query = new URLSearchParams({ scope: level, ...rest });
    return call(`/api/improvements/settings?${query}`);
  };
  return {
    ...improvementDecisionsApi(),
    ...improvementResearchApi(),
    improvementSettingsGet: get,
    improvementSettingsSet: async (target, patch, expectedRevision, reset, onConfirmed) => {
      const { level, ...rest } = target;
      const result = await call<ConfigEditResult>(
        '/api/improvements/settings',
        json('PUT', {
          scope: level,
          ...rest,
          patch,
          expectedRevision,
          ...(reset?.length ? { reset } : {}),
        }),
      );
      if (!result.ok) {
        throw new Error(
          result.reason === 'conflict'
            ? result.message
            : result.errors.map((error) => `${error.path}: ${error.message}`).join('\n'),
        );
      }
      onConfirmed?.();
      try {
        return await get(target);
      } catch (failure) {
        throw new ImprovementSettingsRefreshError(failure);
      }
    },
  };
}
