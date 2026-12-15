import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import type { ImprovementSettingsView } from '../../../src/feature/swarm-config/types/index.ts';
import type {
  ImprovementPage,
  ImprovementState,
} from '../../../src/feature/improvements/types/index.ts';
import {
  parseRequest,
  improvementSettingsViewSchema,
  improvementPageSchema,
} from '../../../src/presentation/ipc/contract/index.ts';
import { actionOf } from '../../../src/presentation/ipc/handlers/access/method-actions.ts';
import { improvementHandlers } from '../../../src/presentation/ipc/handlers/improvements/handlers.ts';
import type { IpcContext } from '../../../src/presentation/ipc/handlers/types.ts';
import { improvementResources } from '../../../src/presentation/ipc/views/improvements/resources.ts';
import { canReadImprovement } from '../../../src/presentation/ipc/handlers/improvements/access.ts';
import { handle } from '../../../src/presentation/ipc/handlers/table.ts';
import { vi } from 'vitest';

const parse = (method: string, params: unknown) =>
  parseRequest(JSON.stringify({ id: 1, method, params }));

describe('strict improvement contract', () => {
  it('matches the domain views', () => {
    expectTypeOf<
      z.infer<typeof improvementSettingsViewSchema>
    >().toEqualTypeOf<ImprovementSettingsView>();
    expectTypeOf<z.infer<typeof improvementPageSchema>>().toMatchTypeOf<ImprovementPage>();
  });

  it.each([
    [
      'improvement_decision_request',
      {
        repository: '/repo',
        proposalId: 'p',
        action: 'accept',
        expectedRevision: 1,
        previewDigest: 'd',
        requestId: 'r',
        human: true,
      },
    ],
    [
      'improvement_decision_request',
      {
        repository: '/repo',
        proposalId: 'p',
        action: 'accept',
        expectedRevision: 1,
        previewDigest: 'd',
        requestId: 'r',
        actor: 'admin',
      },
    ],
    [
      'improvement_decision_request',
      {
        repository: '/repo',
        proposalId: 'p',
        action: 'accept',
        expectedRevision: 1,
        previewDigest: 'd',
        requestId: 'r',
        reason: 'not allowed',
      },
    ],
    [
      'improvement_decision_request',
      {
        repository: '/repo',
        proposalId: 'p',
        action: 'rollback',
        expectedRevision: 1,
        previewDigest: 'd',
        requestId: 'r',
      },
    ],
    ['improvement_decision_confirm', { confirmationId: 'c', human: true }],
    ['improvement_settings_get', { scope: 'global', repository: '/repo' }],
    ['improvement_settings_get', { scope: 'project' }],
    ['improvement_settings_get', { scope: 'project', repository: '/repo', actor: 'admin' }],
    [
      'improvement_settings_set',
      { scope: 'global', repository: '/repo', patch: {}, expectedRevision: 'v' },
    ],
    ['improvement_settings_set', { scope: 'global', patch: { mode: 'on' }, expectedRevision: 'v' }],
    [
      'improvement_settings_set',
      { scope: 'global', patch: { min_roots: 2.5 }, expectedRevision: 'v' },
    ],
    [
      'improvement_settings_set',
      { scope: 'global', patch: { analysis: { tokens: -1 } }, expectedRevision: 'v' },
    ],
    [
      'improvement_settings_set',
      { scope: 'global', patch: { changes: ['shell'] }, expectedRevision: 'v' },
    ],
    [
      'improvement_settings_set',
      { scope: 'global', patch: { enabled: true }, expectedRevision: 'v' },
    ],
    ['improvement_list', { repository: '/repo', limit: 101 }],
    ['improvement_list', { repository: '/repo', offset: -1 }],
    ['improvement_list', { repository: '/repo', stage: 'made_up' }],
    ['improvement_show', { repository: '/repo', id: 'i', execute: true }],
  ])('rejects malformed %s', (method, params) => {
    expect(parse(method, params)).toMatchObject({ code: 'invalid_params' });
  });

  it('maps each scope to the existing action', () => {
    expect(actionOf('improvement_settings_get', { scope: 'global' })).toBe('config.read');
    expect(actionOf('improvement_settings_set', { scope: 'global' })).toBe('config.global.write');
    expect(actionOf('improvement_settings_set', { scope: 'project', repository: '/repo' })).toBe(
      'config.write',
    );
    expect(actionOf('improvement_show', { repository: '/repo', id: 'i' })).toBe('project.read');
  });
});

function state(id: string, pipeline: string): ImprovementState {
  return {
    id,
    repository: '/repo',
    pipeline,
    rev: 1,
    stage: 'observed',
    policyRevision: 'v',
    entities: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('improvement read filtering', () => {
  const visible = state('visible', 'allowed');
  const hidden = state('hidden', 'secret');
  hidden.entities = [{ sourceRootIds: ['secret'] }] as ImprovementState['entities'];
  const context = {
    actor: { kind: 'user', id: 'viewer' },
    services: {
      config: {
        resolveImprovementPolicy: () => ({ history_window: 100, min_roots: 2, cooldown: 10 }),
      },
      registry: { resolve: async () => '/repo' },
      runs: { states: { metadata: () => ({ repository: '/repo', pipeline: 'secret', tags: [] }) } },
      tags: { of: () => [] },
      access: {
        can: (_actor: unknown, _action: string, resource: { pipeline?: string }) =>
          resource.pipeline !== 'secret',
      },
      improvements: {
        detection: { claims: () => [], selectPatterns: () => [] },
        agentBudget: { reservations: () => [] },
        state: {
          metadata: () => [
            { id: 'hidden', repository: '/repo', sourceRootIds: ['secret'] },
            { id: 'visible', repository: '/repo', sourceRootIds: [] },
          ],
          list: () => ({ items: [hidden, visible], total: 2, limit: 100, offset: 0 }),
          show: ({ id }: { id: string }) => ({
            state: id === 'hidden' ? hidden : visible,
            history: [],
          }),
        },
      },
    },
  } as unknown as IpcContext;

  it('filters before pagination and does not leak the hidden count', async () => {
    expect(
      await improvementHandlers.improvement_list({ repository: '/repo', limit: 1 }, context),
    ).toMatchObject({
      items: [{ ...visible, resources: { reservations: [] } }],
      total: 1,
      limit: 1,
      offset: 0,
    });
  });

  it('hides a detail denied by actual pipeline', async () => {
    await expect(
      improvementHandlers.improvement_show({ repository: '/repo', id: 'hidden' }, context),
    ).rejects.toThrow('Improvement not found');
  });

  it('allows scoped source-task grants without a broad synthetic run grant', () => {
    const can = vi.fn(
      (
        _actor: unknown,
        action: string,
        resource: { pipeline?: string; author?: string; tags?: string[] },
      ) =>
        action === 'project.read' ||
        (action === 'run.read' &&
          resource.pipeline === 'source' &&
          resource.author === 'viewer' &&
          resource.tags?.includes('team')),
    );
    const services = {
      ...context.services,
      access: { can },
      tags: { of: () => [{ id: 'tag', name: 'team' }] },
      runs: {
        states: {
          metadata: () => ({
            repository: '/repo',
            pipeline: 'source',
            author: 'viewer',
            tags: ['tag'],
          }),
        },
      },
    };
    expect(
      canReadImprovement({ repository: '/repo', sourceRootIds: ['root'] }, {
        ...context,
        services,
      } as unknown as IpcContext),
    ).toBe(true);
    expect(can).not.toHaveBeenCalledWith(expect.anything(), 'run.read', {
      repository: '/repo',
      pipeline: 'allowed',
    });
  });

  it('loads full snapshots and reservations only for the authorized page', async () => {
    const show = vi.fn(({ id }: { id: string }) => ({ state: state(id, 'allowed'), history: [] }));
    const list = vi.fn(() => {
      throw new Error('full list must not be loaded');
    });
    const reservations = vi.fn(() => []);
    const services = {
      ...context.services,
      improvements: {
        detection: context.services.improvements.detection,
        agentBudget: { reservations },
        state: {
          list,
          show,
          metadata: () =>
            Array.from({ length: 250 }, (_, i) => ({
              id: String(i),
              repository: '/repo',
              sourceRootIds: [],
            })),
        },
      },
    };
    expect(
      await improvementHandlers.improvement_list({ repository: '/repo', offset: 200, limit: 2 }, {
        ...context,
        services,
      } as unknown as IpcContext),
    ).toMatchObject({ total: 250, items: [{ id: '200' }, { id: '201' }] });
    expect(show).toHaveBeenCalledTimes(2);
    expect(reservations).toHaveBeenCalledTimes(2);
    expect(list).not.toHaveBeenCalled();
  });

  it('does not expose source ids when a linked run is unknown or unreadable', () => {
    const related = {
      ...visible,
      entities: [
        {
          kind: 'problem',
          id: 'p',
          improvementId: 'visible',
          repository: '/repo',
          pipeline: 'allowed',
          rev: 1,
          policyRevision: 'v',
          sourceVersions: { config: 'v' },
          sourceRootIds: ['root'],
          patternKey: 'key',
          factRefs: ['fact'],
        },
      ],
    } as ImprovementState;
    const services = {
      ...context.services,
      tags: { of: () => [] },
      runs: { states: { metadata: () => null } },
    };
    expect(
      canReadImprovement({ ...related, sourceRootIds: ['root'] }, {
        ...context,
        services,
      } as unknown as IpcContext),
    ).toBe(false);
    const privateServices = {
      ...services,
      access: {
        can: (_actor: unknown, _action: string, resource: { author?: string }) =>
          resource.author !== 'private',
      },
      runs: {
        states: {
          metadata: () => ({
            repository: '/repo',
            pipeline: 'allowed',
            author: 'private',
            tags: [],
          }),
        },
      },
    };
    expect(
      canReadImprovement({ ...related, sourceRootIds: ['root'] }, {
        ...context,
        services: privateServices,
      } as unknown as IpcContext),
    ).toBe(false);
  });
});

describe('improvement resource measurements', () => {
  it('keeps unknown distinct from measured zero, separately for cost and tokens', () => {
    const base = {
      id: 'i',
      repository: '/repo',
      attempt: 1,
      fingerprint: 'f',
      admittedAt: 1,
      timeoutMs: 100,
      reserved: 2,
      reservedTokens: 50,
      finishedAt: null,
    };
    const view = improvementResources([
      { ...base, stage: 'analysis', measured: null, measuredTokens: null },
      { ...base, stage: 'generation', finishedAt: 2, measured: 0, measuredTokens: 0 },
    ]);
    expect(view.usage.analysis).toEqual({
      reserved: 2,
      reservedTokens: 50,
      measured: null,
      measuredTokens: null,
      unknown: 1,
      unknownTokens: 1,
    });
    expect(view.usage.generation).toEqual({
      reserved: 2,
      reservedTokens: 50,
      measured: 0,
      measuredTokens: 0,
      unknown: 0,
      unknownTokens: 0,
    });
  });
});

describe('improvement operator boundary regressions', () => {
  it.each(['local', 'system'] as const)(
    'requires a user for all four server methods (%s)',
    async (kind) => {
      const resolve = vi.fn(async () => '/repo');
      const context = {
        actor: { kind },
        log: vi.fn(),
        services: {
          config: { serverSettings: () => ({ enabled: true }) },
          registry: { resolve, pathOf: () => '/repo' },
          audit: { record: vi.fn() },
          now: () => 1,
        },
      } as unknown as IpcContext;
      for (const [method, params] of [
        ['improvement_settings_get', { scope: 'global' }],
        ['improvement_settings_set', { scope: 'global', patch: {}, expectedRevision: 'v' }],
        ['improvement_list', { repository: '/repo' }],
        ['improvement_show', { repository: '/repo', id: 'i' }],
      ] as const) {
        const parsed = parse(method, params);
        if (!('request' in parsed)) throw new Error('invalid fixture');
        await expect(handle(parsed.request, context)).rejects.toThrow(
          'authenticated user required',
        );
      }
    },
  );

  it('authorizes the canonical project and never registers an unknown read', async () => {
    const can = vi.fn((_actor, _action, resource) => resource.repository !== '/denied');
    const resolve = vi.fn(async (reference: string) => {
      if (reference === 'unknown') throw new Error('unknown repository');
      return '/denied';
    });
    const settings = vi.fn();
    const context = {
      actor: { kind: 'user', user: { id: 'viewer' } },
      log: vi.fn(),
      services: {
        improvementsEnabled: true,
        config: { serverSettings: () => ({ enabled: true }), improvementSettings: settings },
        registry: { resolve, pathOf: (ref: string) => ref, entry: () => undefined },
        access: { can },
        audit: { record: vi.fn() },
        now: () => 1,
      },
    } as unknown as IpcContext;
    for (const repository of ['alias', '/denied/subdir', 'unknown']) {
      const parsed = parse('improvement_settings_get', { scope: 'project', repository });
      if (!('request' in parsed)) throw new Error('invalid fixture');
      await expect(handle(parsed.request, context)).rejects.toThrow();
    }
    expect(can).toHaveBeenCalledWith(context.actor, 'config.read', { repository: '/denied' });
    expect(settings).not.toHaveBeenCalled();
  });

  it('returns safe field paths without submitted values or unknown field names', () => {
    const result = parse('improvement_settings_set', {
      scope: 'global',
      expectedRevision: 'v',
      patch: { analysis: { tokens: 'TOP_SECRET' }, TOP_SECRET_KEY: true },
    });
    expect(result).toMatchObject({ code: 'invalid_params' });
    expect(JSON.stringify(result)).toContain('params.patch.analysis.tokens');
    expect(JSON.stringify(result)).not.toContain('TOP_SECRET');
    expect(parse('improvement_settings_get', { scope: 'global', pipeline: 'p' })).toMatchObject({
      code: 'invalid_params',
    });
  });

  it.each(['conflict', 'invalid'] as const)(
    'audits a returned %s save as failed',
    async (reason) => {
      const record = vi.fn();
      const result =
        reason === 'conflict'
          ? { ok: false, reason, message: 'conflict' }
          : { ok: false, reason, errors: [{ path: 'model', message: 'invalid' }] };
      const context = {
        actor: { kind: 'user', user: { id: 'viewer' } },
        log: vi.fn(),
        services: {
          config: { serverSettings: () => ({ enabled: true }) },
          edits: { improvements: async () => result },
          improvementsEnabled: true,
          access: { can: () => true },
          audit: { record },
          now: () => 1,
        },
      } as unknown as IpcContext;
      const parsed = parse('improvement_settings_set', {
        scope: 'global',
        patch: {},
        expectedRevision: 'v',
      });
      if (!('request' in parsed)) throw new Error('invalid fixture');
      expect(await handle(parsed.request, context)).toEqual(result);
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'failed' }));
    },
  );
});
