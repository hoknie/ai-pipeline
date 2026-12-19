import { expect, it, vi } from 'vitest';

import { routeTable } from '../../../src/presentation/web/routes/dispatch/table.ts';
import type { RouteKit } from '../../../src/presentation/web/routes/types.ts';

const step = '/api/runs/run1/groups/login/steps/code';
const group = '/api/runs/run1/groups/login';
const scope = { runId: 'run1', group: 'login', step: 'code' };

function webProxy() {
  const call = vi.fn(async (_method: string, _params: unknown) => ({ ok: true }));
  const { table } = routeTable({ call, options: {} } as unknown as RouteKit);
  return {
    call,
    async send(method: string, url: string, body?: unknown, base = step) {
      const { pathname, searchParams } = new URL(`${base}${url}`, 'http://panel');
      const route = table.find((entry) => entry.method === method && entry.pattern.test(pathname));
      if (!route) throw new Error('no registered route');
      return route.handle(
        route.pattern.exec(pathname)!.slice(1).map(decodeURIComponent),
        body,
        '',
        searchParams,
      );
    },
  };
}

it('guards legacy Web group cancellation independently of any claimed evidence address', async () => {
  const { call, send } = webProxy();
  await send('POST', '/cancel', { step: 'review', legacyGroup: false }, group);
  expect(call).toHaveBeenCalledExactlyOnceWith('cancel', {
    runId: 'run1',
    group: 'login',
    legacyGroup: true,
  });
});

it('forwards addressed observations, both bounded output streams, and the original command key', async () => {
  const { call, send } = webProxy();
  await send('GET', '/observations?attempt=2');
  expect(call).toHaveBeenLastCalledWith('run_observations', { ...scope, attempt: 2 });
  for (const stream of ['stdout', 'stderr']) {
    await send(
      'GET',
      `/artifacts/check-output?attempt=2&receiptId=r%3A1&stream=${stream}&offset=42&limit=16`,
    );
    expect(call).toHaveBeenLastCalledWith('run_check_output', {
      ...scope,
      attempt: 2,
      receiptId: 'r:1',
      stream,
      offset: 42,
      limit: 16,
    });
  }
  const rerun = {
    key: 'once',
    expectedRevision: 9,
    action: 'rerun',
    previousReceipt: 'r:1',
    reason: 'Confirm the failure',
  };
  await send('POST', '/operator', rerun);
  expect(call).toHaveBeenLastCalledWith('run_operator', { ...scope, ...rerun });
});

it('rejects malformed offsets, foreign scope in bodies, worker tokens and unchecked command payloads', async () => {
  const { call, send } = webProxy();
  const output = '/artifacts/check-output?attempt=2&receiptId=r&stream=stdout&offset=0&limit=16';
  for (const path of [
    output.replace('offset=0', 'offset=-1'),
    output.replace('limit=16', 'limit=65537'),
    output.replace('stream=stdout', 'stream=combined'),
    `${output}&offset=2`,
    `${output}&token=worker`,
  ])
    await expect(send('GET', path)).rejects.toThrow();
  const command = { key: 'once', expectedRevision: 9, action: 'pause' };
  for (const body of [
    { ...command, group: 'foreign' },
    { ...command, argv: ['arbitrary'] },
    { ...command, expectedRevision: '9' },
    { ...command, action: 'rerun', previousReceipt: 'r', reason: ' ' },
  ])
    await expect(send('POST', '/operator', body)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
});
