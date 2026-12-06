import type {
  ImprovementScope,
  ImprovementSettings,
  ImprovementSettingsView,
} from '../../../../../src/feature/swarm-config/types/index.ts';
import { call, json } from '../http.ts';
import type { ConfigEditResult } from '../types.ts';
import {
  improvementDecisionsApi,
  type ImprovementDecisionsApi,
} from './improvementDecisionsApi.ts';

export interface ImprovementsApi extends ImprovementDecisionsApi {
  improvementSettingsGet(scope: ImprovementScope): Promise<ImprovementSettingsView>;
  improvementSettingsSet(
    scope: ImprovementScope,
    patch: ImprovementSettings,
    expectedRevision: string,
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
    improvementSettingsGet: get,
    improvementSettingsSet: async (target, patch, expectedRevision) => {
      const { level, ...rest } = target;
      const result = await call<ConfigEditResult>(
        '/api/improvements/settings',
        json('PUT', { scope: level, ...rest, patch, expectedRevision }),
      );
      if (!result.ok) {
        throw new Error(
          result.reason === 'conflict'
            ? result.message
            : result.errors.map((error) => `${error.path}: ${error.message}`).join('\n'),
        );
      }
      return get(target);
    },
  };
}
