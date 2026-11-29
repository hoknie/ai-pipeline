import {
  improvementSettingsGetSchema,
  improvementSettingsSetSchema,
} from '../../../ipc/contract/index.ts';
import { parseBody } from '../../http.ts';
import type { Route, RouteKit } from '../types.ts';

/** These routes pass the same discriminated scope as IPC, never infer a global write. */
export function improvementRoutes({ call }: RouteKit): Route[] {
  return [
    {
      method: 'GET',
      pattern: /^\/api\/improvements\/settings$/,
      handle: (_match, _body, _repository, query) =>
        call(
          'improvement_settings_get',
          parseBody(improvementSettingsGetSchema, Object.fromEntries(query)),
        ),
    },
    {
      method: 'PUT',
      pattern: /^\/api\/improvements\/settings$/,
      handle: (_match, body) =>
        call('improvement_settings_set', parseBody(improvementSettingsSetSchema, body)),
    },
  ];
}
