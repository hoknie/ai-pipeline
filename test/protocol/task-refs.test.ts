import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  requestSchema,
  taskRefsParams,
  type ParamsOf,
  type TaskRefView,
  type TaskRefsView,
} from '../../src/presentation/ipc/contract/index.ts';
import { queueRoutes } from '../../src/presentation/web/routes/queue.ts';
import type { RouteKit } from '../../src/presentation/web/routes/types.ts';
import { requestRepository } from '../../src/presentation/web/request.ts';

describe('read-only task references contract', () => {
  it('accepts up to 100 keys, including an empty batch, and refuses invalid parameter types', () => {
    expect(
      requestSchema.safeParse({ method: 'task_refs', params: { keys: ['SHOP-API-7'] } }).success,
    ).toBe(true);
    expect(taskRefsParams.parse({ keys: [] })).toEqual({ keys: [] });
    expect(taskRefsParams.safeParse({ keys: Array(100).fill('AIP-7') }).success).toBe(true);
    expect(taskRefsParams.safeParse({ keys: Array(101).fill('AIP-7') }).success).toBe(false);
    for (const keys of [undefined, 'AIP-7', [7], [''], ['X'.repeat(129)]]) {
      expect(taskRefsParams.safeParse({ keys }).success).toBe(false);
    }
    expectTypeOf<ParamsOf<'task_refs'>>().toEqualTypeOf<{ keys: string[] }>();
    expectTypeOf<TaskRefsView>().toEqualTypeOf<{ refs: TaskRefView[] }>();
    expectTypeOf<TaskRefView>().toEqualTypeOf<{
      key: string;
      repository: string;
      id: string;
      ref: 'item' | 'run';
      title: string;
    }>();
  });

  it('validates the HTTP body and forwards a repository-free read', async () => {
    const calls: unknown[] = [];
    const answer: TaskRefsView = { refs: [] };
    const kit = {
      call: async (method: string, params: unknown) => {
        calls.push({ method, params });
        return answer;
      },
    } as RouteKit;
    const route = queueRoutes(kit).find((route) => route.pattern.test('/api/tasks/refs'))!;
    expect(route.method).toBe('POST');
    expect(await route.handle([], { keys: ['AIP-7'] }, '/ignored', new URLSearchParams())).toBe(
      answer,
    );
    expect(calls).toEqual([{ method: 'task_refs', params: { keys: ['AIP-7'] } }]);
    expect(() =>
      route.handle([], { keys: Array(101).fill('AIP-7') }, '', new URLSearchParams()),
    ).toThrow();
    expect(calls).toHaveLength(1);
    await expect(requestRepository(new URL('http://localhost/api/tasks/refs'), {})).resolves.toBe(
      '',
    );
  });
});
