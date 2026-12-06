import { describe, expect, it, vi } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { createImprovementsServices } from '../../../src/feature/improvements/services/index.ts';
import { improvementHandlers } from '../../../src/presentation/ipc/handlers/improvements/handlers.ts';
import type { IpcContext } from '../../../src/presentation/ipc/handlers/types.ts';
import { events, scope } from '../../feature/improvements/fixtures.ts';
import { improvementListSchema } from '../../../src/presentation/ipc/contract/index.ts';
import { researchView } from '../../../src/presentation/ipc/handlers/improvements/research.ts';

function fixture() {
  const database = new Database(':memory:');
  let at = 10;
  const publish = { changed: vi.fn() };
  const policy = { resolve: () => ({ mode: 'automatic_probes' as const, revision: 'policy' }) };
  const improvements = createImprovementsServices({ database, now: () => at, policy, publish });
  const seed = (
    id: string,
    count: number,
    time: number,
    rejected = false,
    pipeline = scope.pipeline,
  ) => {
    at = time;
    for (const [index, original] of events().slice(0, count).entries()) {
      const event = structuredClone(original);
      if ('entity' in event) {
        const entity = event.entity;
        entity.pipeline = pipeline;
        entity.improvementId = id;
        entity.id = `${id}:${entity.id}`;
        entity.sourceRootIds = [`root-${id}`, `second-${id}`];
        if (entity.kind === 'experiment') entity.sourceRootId = `root-${id}`;
        for (const key of [
          'problemId',
          'hypothesisId',
          'candidateId',
          'experimentId',
          'proposalId',
        ] as const)
          if (key in entity)
            (entity as unknown as Record<string, unknown>)[key] =
              `${id}:${(entity as unknown as Record<string, unknown>)[key]}`;
        if (entity.kind === 'decision' && rejected) entity.outcome = 'rejected';
      }
      improvements.state.record({
        ...scope,
        pipeline,
        id,
        expectedRevision: index,
        policyRevision: 'policy',
        eventId: `${id}:${index}`,
        event,
      });
    }
  };
  let missing = false;
  const context = {
    actor: { kind: 'user' },
    services: {
      improvements,
      registry: { resolve: async (repository: string) => repository },
      config: {
        resolveImprovementPolicy: () => ({ history_window: 100, min_roots: 2, cooldown: 10 }),
      },
      runs: {
        states: {
          runOfQueueItem: (_repository: string, id: string) =>
            id === 'departed' ? { run: { id: 'root-a' } } : undefined,
          metadata: (id: string) =>
            missing ? null : { repository: '/project', pipeline: 'build', author: id, tags: [] },
        },
      },
      tags: { of: () => [] },
      access: {
        can: (_actor: unknown, _action: string, resource: { author?: string }) =>
          resource.author !== 'root-hidden',
      },
      queue: {
        store: {
          findItem: (id: string) =>
            id === 'departed'
              ? undefined
              : {
                  queue: { repository: '/project' },
                  item: { run: id === 'waiting' ? null : 'root-a' },
                },
        },
      },
    },
  } as unknown as IpcContext;
  return {
    database,
    improvements,
    context,
    publish,
    policy,
    seed,
    missing: () => {
      missing = true;
    },
  };
}

describe('authorized research projection', () => {
  it.each([0, 1])('hides a forbidden research pipeline with %s source entities', async (count) => {
    const f = fixture();
    try {
      f.seed('protected', 1, 10, false, 'protected');
      f.seed('visible', 1, 10);
      const metadata = f.improvements.state.metadata.bind(f.improvements.state);
      vi.spyOn(f.improvements.state, 'metadata').mockImplementation((query) =>
        metadata(query).map((item) => ({
          ...item,
          sourceRootIds: count ? item.sourceRootIds : [],
        })),
      );
      const show = f.improvements.state.show.bind(f.improvements.state);
      vi.spyOn(f.improvements.state, 'show').mockImplementation((query) => {
        const detail = show(query);
        return {
          ...detail,
          state: {
            ...detail.state,
            entities: count ? detail.state.entities : [],
          },
        };
      });
      f.context.services.access.can = (_actor, action, resource) =>
        !(action === 'project.read' && resource?.pipeline === 'protected');
      const query = { repository: scope.repository };
      expect(await improvementHandlers.improvement_list(query, f.context)).toMatchObject({
        total: 1,
        items: [{ id: 'visible' }],
        summary: {
          problems: 1,
          hypotheses: 0,
          experiments: 0,
          awaitingDecision: 0,
          accepted: 0,
          rejected: 0,
        },
      });
      await expect(
        improvementHandlers.improvement_show({ ...scope, id: 'protected' }, f.context),
      ).rejects.toThrow('not found');
      f.context.services.access.can = () => true;
      const allowed = await improvementHandlers.improvement_list(query, f.context);
      expect(allowed.items.map((item) => item.id).sort()).toEqual(['protected', 'visible']);
      expect(allowed).toMatchObject({
        total: 2,
        summary: {
          problems: 2,
          hypotheses: 0,
          experiments: 0,
          awaitingDecision: 0,
          accepted: 0,
          rejected: 0,
        },
      });
    } finally {
      f.database.close();
    }
  });

  it('keeps the terminal reason without attempting an unavailable decision preview', async () => {
    const f = fixture();
    try {
      f.seed('a', 8, 10);
      f.improvements.state.cancelCurrent({ ...scope, id: 'a' }, 'cancel-a', {
        code: 'cancelled_by_operator',
      });
      const preview = vi.fn(async () => {
        throw new Error('terminal stage');
      });
      const context = {
        ...f.context,
        services: {
          ...f.context.services,
          improvements: { ...f.improvements, decisions: { preview } },
          improvementDecisionContexts: { read: () => ({}) },
        },
      } as unknown as IpcContext;
      expect(
        await researchView(f.improvements.state.show({ ...scope, id: 'a' }).state, context),
      ).toMatchObject({
        diff: null,
        actions: { accept: false, reject: false, reason: 'cancelled_by_operator' },
      });
      expect(preview).not.toHaveBeenCalled();
    } finally {
      f.database.close();
    }
  });

  it('uses project and pipeline-scoped execution rights for every projected action', async () => {
    const f = fixture();
    try {
      f.seed('a', 8, 10);
      const state = f.improvements.state.show({ ...scope, id: 'a' }).state;
      const ctx = {
        ...f.context,
        services: {
          ...f.context.services,
          improvementDecisionContexts: { read: () => ({}) },
          improvements: {
            ...f.improvements,
            decisions: { preview: async () => ({ diff: '+safe', pipeline: state.pipeline }) },
          },
          access: {
            can: (_actor: unknown, action: string, resource: { pipeline?: string }) =>
              !['config.write', 'improvement.cancel'].includes(action) ||
              resource.pipeline === undefined,
          },
        },
      } as unknown as IpcContext;
      expect(await researchView(state, ctx)).toMatchObject({
        actions: { pause: false, cancel: false, accept: false, reject: false },
      });
      ctx.services.access.can = () => true;
      expect(await researchView(state, ctx)).toMatchObject({
        actions: { pause: true, cancel: true, accept: true, reject: true },
      });
      ctx.services.access.can = (_actor, action) => action !== 'project.read';
      expect(await researchView(state, ctx)).toMatchObject({
        actions: { pause: false, cancel: false, accept: false, reject: false },
      });
    } finally {
      f.database.close();
    }
  });
  it('blocks stale acceptance but keeps durable-preview rejection available', async () => {
    const f = fixture();
    try {
      f.seed('a', 8, 10);
      const state = f.improvements.state.show({ ...scope, id: 'a' }).state;
      const context = {
        ...f.context,
        services: {
          ...f.context.services,
          improvementDecisionContexts: { read: () => ({}) },
          improvements: {
            ...f.improvements,
            decisions: {
              preview: async () => ({
                diff: '+allowed target only',
                staleReason: 'comparison_stale',
                pipeline: 'build',
              }),
            },
          },
        },
      } as unknown as IpcContext;
      expect(await researchView(state, context)).toMatchObject({
        diff: '+allowed target only',
        actions: { accept: false, reject: true, reason: 'comparison_stale' },
      });
      expect(await researchView({ ...state, stage: 'stale' }, context)).toMatchObject({
        actions: { accept: false, reject: false },
      });
    } finally {
      f.database.close();
    }
  });

  it('counts reached chains once before pagination after filters and source visibility', async () => {
    const f = fixture();
    try {
      f.seed('a', 8, 10);
      f.seed('b', 9, 20);
      f.seed('c', 9, 30, true);
      f.seed('hidden', 8, 15);
      const list = (params: object) =>
        improvementHandlers.improvement_list({ ...scope, ...params }, f.context);
      expect(await list({ updatedFrom: 10, updatedTo: 30, limit: 1, offset: 1 })).toMatchObject({
        total: 2,
        items: [{ id: 'b' }],
        summary: {
          problems: 2,
          hypotheses: 2,
          experiments: 2,
          awaitingDecision: 1,
          accepted: 1,
          rejected: 0,
        },
      });
      expect(
        await list({ sourceRunId: 'root-c', stage: 'rejected', updatedFrom: 30, updatedTo: 31 }),
      ).toMatchObject({
        total: 1,
        summary: { problems: 1, hypotheses: 1, experiments: 1, accepted: 0, rejected: 1 },
      });
      expect(await list({ sourceTaskId: 'waiting' })).toMatchObject({ total: 0, items: [] });
      expect(await list({ sourceTaskId: 'started' })).toMatchObject({
        total: 1,
        items: [{ id: 'a' }],
      });
      expect(await list({ sourceTaskId: 'departed' })).toMatchObject({
        total: 1,
        items: [{ id: 'a' }],
      });
      f.missing();
      expect(await list({})).toMatchObject({ total: 0, summary: { problems: 0, experiments: 0 } });
    } finally {
      f.database.close();
    }
  });

  it('pauses exactly one durable chain with revision checking, preserves charges on cancellation', async () => {
    const f = fixture();
    try {
      f.seed('a', 5, 10);
      f.seed('b', 5, 10);
      await expect(
        improvementHandlers.improvement_pause(
          { repository: '/project', id: 'a', expectedRevision: 4 },
          f.context,
        ),
      ).rejects.toThrow('revision conflict');
      await improvementHandlers.improvement_pause(
        { repository: '/project', id: 'a', expectedRevision: 5 },
        f.context,
      );
      const restarted = createImprovementsServices({
        database: f.database,
        now: () => 30,
        policy: f.policy,
      });
      expect(restarted.state.show({ ...scope, id: 'a' }).state.stage).toBe('paused');
      expect(restarted.state.show({ ...scope, id: 'b' }).state.stage).toBe('candidate');
      f.improvements.agentBudget.reserve({
        id: 'a',
        repository: '/project',
        stage: 'analysis',
        attempt: 1,
        fingerprint: 'charge',
        now: 10,
        timeoutMs: 1000,
        upperBound: 3,
        upperBoundTokens: 100,
        guaranteed: true,
        limits: {
          global24h: 10,
          project24h: 10,
          global24hTokens: 1000,
          project24hTokens: 1000,
          globalSlots: 2,
          projectSlots: 2,
          maxAttempts: 2,
          maxTimeoutMs: 1000,
          perAttempt: 5,
          perAttemptTokens: 100,
        },
      });
      f.improvements.agentBudget.finish('a', 'analysis', 1, 20, 2, 40);
      const before = f.improvements.agentBudget.reservations('/project', 'a');
      const beforeUsage = f.improvements.agentBudget.usage('analysis', 30, '/project');
      expect(beforeUsage).toMatchObject({ charged: 2, chargedTokens: 40 });
      await improvementHandlers.improvement_cancel(
        { repository: '/project', id: 'a', expectedRevision: 6 },
        f.context,
      );
      expect(restarted.state.show({ ...scope, id: 'a' }).state.stage).toBe('cancelled');
      expect(restarted.state.show({ ...scope, id: 'b' }).state.stage).toBe('candidate');
      expect(f.improvements.agentBudget.reservations('/project', 'a')).toEqual(before);
      expect(f.improvements.agentBudget.usage('analysis', 30, '/project')).toEqual(beforeUsage);
      expect(f.publish.changed).toHaveBeenCalled();
      await expect(
        improvementHandlers.improvement_show({ repository: '/other', id: 'a' }, f.context),
      ).rejects.toThrow('not found');
    } finally {
      f.database.close();
    }
  });

  it('rejects empty/reversed periods instead of silently changing the selection', () => {
    expect(
      improvementListSchema.safeParse({ ...scope, updatedFrom: 20, updatedTo: 20 }).success,
    ).toBe(false);
    expect(
      improvementListSchema.safeParse({ ...scope, updatedFrom: 21, updatedTo: 20 }).success,
    ).toBe(false);
  });
});
