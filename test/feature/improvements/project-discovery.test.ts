import { expect, it, vi } from 'vitest';
import { improvementDiscovery } from '../../../src/app/improvements/discovery.ts';
import { finish, group, run, step } from '../runs/helpers.ts';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { createImprovementsServices } from '../../../src/feature/improvements/services/create.ts';
import { resolveImprovementPolicy } from '../../../src/feature/swarm-config/services/improvements/resolve.ts';
import type { ImprovementSettings } from '../../../src/feature/swarm-config/types/index.ts';

it('does not start generation when stopped during the production handoff', async () => {
  const controller = new AbortController();
  const dispatch = vi.fn(() => controller.abort());
  const generate = vi.fn();
  const deps = {
    services: () => ({
      analysis: { recover: vi.fn() },
      handoff: { dispatch },
      generation: { dispatch: generate },
    }),
    registry: { entries: () => [] },
  };
  await improvementDiscovery(deps as unknown as Parameters<typeof improvementDiscovery>[0]).scan(
    controller.signal,
  );
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(generate).not.toHaveBeenCalled();
});

it.each<[string, Partial<ImprovementSettings>, Partial<ImprovementSettings>]>([
  ['global_disabled', { mode: 'off' }, {}],
  ['project_consent_required', {}, { mode: 'off' }],
  ['project_excluded', {}, { projects: [] }],
  ['pipeline_excluded', {}, { pipelines: [] }],
])('cheap detection still enforces %s', (reason, globalPatch, projectPatch) => {
  const settings: ImprovementSettings = {
    mode: 'proposals',
    projects: ['/healthy'],
    pipelines: ['feature'],
  };
  const policy = resolveImprovementPolicy(
    { ...settings, ...globalPatch },
    { ...settings, ...projectPatch },
    { level: 'project', repository: '/healthy', pipeline: 'feature' },
    undefined,
    'detection',
  );
  expect(policy.mode).toBe('off');
  expect(policy.unavailableReason?.code).toBe(reason);
});

it('isolates invalid project configuration and still analyzes and dispatches a healthy project', async () => {
  const scan = vi.fn(async () => {});
  const dispatch = vi.fn();
  const generate = vi.fn(async (_signal: AbortSignal) => {
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
  const recordTerminal = vi.fn();
  const log = vi.fn();
  const sources = ['one', 'two'].map((id) => {
    const state = run(1, { id, now: 100 });
    state.run.repository = '/healthy';
    state.run.origin = 'ordinary';
    step(state, 200);
    finish(state, 'rejected', { now: 300 });
    group(state).status = 'failed';
    state.run.finishedAt = 400;
    return state;
  });
  const deps = {
    services: () => ({
      analysis: { recover: vi.fn() },
      detection: { watermark: () => 0, recordTerminal },
      hypotheses: { scan },
      handoff: { dispatch },
      generation: { dispatch: generate },
    }),
    registry: { entries: () => [{ path: '/broken' }, { path: '/healthy' }] },
    config: {
      load: (path: string) => {
        if (path === '/broken') throw new Error('invalid YAML');
        return { pipelines: [{ id: 'feature', steps: [{ id: 'plan' }] }] };
      },
      resolveImprovementDetectionPolicy: () => ({
        mode: 'proposals',
        analysis_period: 1,
        history_window: 100,
      }),
      resolveImprovementPolicy: () => ({ mode: 'proposals', changes: ['additional_prompt'] }),
    },
    runs: { states: { page: () => ({ runs: sources, next: null }) } },
    now: () => 1000,
    availability: async () => () => true,
    log,
  };
  // Narrow stand-ins exercise the actual application adapter, not its scheduler.
  const controller = new AbortController();
  const discovery = improvementDiscovery(
    deps as unknown as Parameters<typeof improvementDiscovery>[0],
  );
  await discovery.scan(controller.signal);
  expect(log).toHaveBeenCalledWith('improvements: /broken: invalid YAML');
  expect(recordTerminal).toHaveBeenCalledTimes(1);
  expect(recordTerminal).toHaveBeenCalledWith(
    expect.objectContaining({
      facts: [
        expect.objectContaining({ rootId: 'one', reason: 'rejection' }),
        expect.objectContaining({ rootId: 'two', reason: 'rejection' }),
      ],
    }),
  );
  expect(scan).toHaveBeenCalledWith(
    expect.objectContaining({ repository: '/healthy' }),
    expect.any(AbortSignal),
  );
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(generate).toHaveBeenCalledExactlyOnceWith(controller.signal);
  controller.abort();
  await discovery.scan(controller.signal);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(generate).toHaveBeenCalledTimes(1);
});

it.each(['missing_model', 'zero_tokens'] as const)(
  'retains evidence and the paid-admission reason with real resolution: %s',
  async (failure) => {
    const database = new Database(':memory:');
    const analyze = vi.fn();
    const settings: ImprovementSettings = {
      mode: 'proposals',
      projects: ['/healthy'],
      pipelines: ['feature'],
      agent: 'claude',
      ...(failure === 'missing_model' ? {} : { model: 'sonnet' }),
      analysis: {
        cost: 10,
        tokens: failure === 'zero_tokens' ? 0 : 100,
        per_attempt_cost: 2,
        per_attempt_tokens: 20,
        concurrency: 1,
      },
    };
    const scope = { level: 'project', repository: '/healthy', pipeline: 'feature' } as const;
    const resolve = (purpose: 'analysis' | 'detection') =>
      resolveImprovementPolicy(settings, settings, scope, () => true, purpose);
    const services = createImprovementsServices({
      database,
      now: () => 1000,
      policy: { resolve: () => ({ mode: 'off', revision: resolve('analysis').revision }) },
      analyzer: { guarantee: vi.fn(), analyze },
    });
    const sources = ['one', 'two'].map((id) => {
      const state = run(1, { id, now: 100 });
      state.run.repository = '/healthy';
      state.run.origin = 'ordinary';
      step(state, 200);
      finish(state, 'rejected', { now: 300 });
      group(state).status = 'failed';
      state.run.finishedAt = 400;
      return state;
    });
    try {
      const deps = {
        services: () => services,
        registry: { entries: () => [{ path: '/healthy' }] },
        config: {
          load: () => ({ pipelines: [{ id: 'feature', steps: [{ id: 'plan' }] }] }),
          resolveImprovementDetectionPolicy: () => resolve('detection'),
          resolveImprovementPolicy: () => resolve('analysis'),
        },
        runs: { states: { page: () => ({ runs: sources, next: null }) } },
        now: () => 1000,
        availability: async () => () => true,
      };
      await improvementDiscovery(
        deps as unknown as Parameters<typeof improvementDiscovery>[0],
      ).scan(new AbortController().signal);
      const claims = services.detection.claims();
      expect(claims).toHaveLength(1);
      expect(claims[0]?.snapshot.sourceRootIds).toHaveLength(2);
      expect(claims[0]?.reason).toBe(
        failure === 'missing_model' ? 'model_unavailable' : 'budget_exhausted',
      );
      expect(analyze).not.toHaveBeenCalled();
    } finally {
      database.close();
    }
  },
);
