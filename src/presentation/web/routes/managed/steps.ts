import { requestSchema } from '../../../ipc/contract/index.ts';
import { panel } from '../../errors.ts';
import { parseBody } from '../../http.ts';
import { segment, type Route, type RouteKit } from '../types.ts';

const stepPath = `^/api/runs/${segment}/groups/${segment}/steps/${segment}`;

function scope([runId = '', group = '', step = '']: string[]) {
  return { runId, group, step };
}

/** Read only declared HTTP query parameters; transport schemas enforce bounds and shapes. */
function stepQuery(query: URLSearchParams, fields: readonly string[], numeric: readonly string[]) {
  const values: Record<string, string | number> = Object.create(null);
  for (const [key, text] of query) {
    if (!fields.includes(key) || key in values) throw panel('invalid', 'invalid step query');
    values[key] = numeric.includes(key) && /^(0|[1-9]\d*)$/.test(text) ? Number(text) : text;
  }
  return values;
}

function operatorBody(body: unknown) {
  if (body === null || typeof body !== 'object' || Array.isArray(body))
    throw panel('invalid', 'expected an operator command');
  if (['runId', 'group', 'step'].some((key) => Object.hasOwn(body, key)))
    throw panel('invalid', 'the address identifies the managed step');
  return body;
}

export function managedStepRoutes({ call }: RouteKit): Route[] {
  return [
    {
      method: 'GET',
      pattern: new RegExp(`${stepPath}/observations$`),
      handle: (parts, _body, _repository, query) => {
        const { params } = parseBody(requestSchema, {
          method: 'run_observations',
          params: { ...scope(parts), ...stepQuery(query, ['attempt'], ['attempt']) },
        }) as Extract<ReturnType<typeof requestSchema.parse>, { method: 'run_observations' }>;
        return call('run_observations', params);
      },
    },
    {
      method: 'GET',
      pattern: new RegExp(`${stepPath}/artifacts/check-output$`),
      handle: (parts, _body, _repository, query) => {
        const numeric = ['attempt', 'offset', 'limit'];
        const { params } = parseBody(requestSchema, {
          method: 'run_check_output',
          params: {
            ...scope(parts),
            ...stepQuery(query, [...numeric, 'receiptId', 'stream'], numeric),
          },
        }) as Extract<ReturnType<typeof requestSchema.parse>, { method: 'run_check_output' }>;
        return call('run_check_output', params);
      },
    },
    {
      method: 'POST',
      pattern: new RegExp(`${stepPath}/operator$`),
      handle: (parts, body) => {
        const { params } = parseBody(requestSchema, {
          method: 'run_operator',
          params: { ...operatorBody(body), ...scope(parts) },
        }) as Extract<ReturnType<typeof requestSchema.parse>, { method: 'run_operator' }>;
        return call('run_operator', params);
      },
    },
  ];
}
