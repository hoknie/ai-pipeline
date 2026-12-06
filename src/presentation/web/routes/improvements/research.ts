import {
  improvementListSchema,
  improvementShowSchema,
  improvementPauseSchema,
  improvementCancelSchema,
} from '../../../ipc/contract/index.ts';
import { parseBody } from '../../http.ts';
import type { Route, RouteKit } from '../types.ts';

export function improvementResearchRoutes({ call }: RouteKit): Route[] {
  return [
    {
      method: 'GET',
      pattern: /^\/api\/improvements\/research$/,
      handle: (_match, _body, _repository, query) => {
        const input: Record<string, unknown> = Object.fromEntries(query);
        for (const key of ['limit', 'offset', 'updatedFrom', 'updatedTo'])
          if (input[key] !== undefined)
            input[key] = input[key] === '' ? Number.NaN : Number(input[key]);
        return call('improvement_list', parseBody(improvementListSchema, input));
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/improvements\/research\/detail$/,
      handle: (_match, _body, _repository, query) =>
        call('improvement_show', parseBody(improvementShowSchema, Object.fromEntries(query))),
    },
    {
      method: 'POST',
      pattern: /^\/api\/improvements\/research\/pause$/,
      handle: (_match, body) => call('improvement_pause', parseBody(improvementPauseSchema, body)),
    },
    {
      method: 'POST',
      pattern: /^\/api\/improvements\/research\/cancel$/,
      handle: (_match, body) =>
        call('improvement_cancel', parseBody(improvementCancelSchema, body)),
    },
  ];
}
