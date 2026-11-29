import { afterEach, expect, it, vi } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { createImprovementsServices } from '../../../src/feature/improvements/services/index.ts';
import { PolicyBudgetService } from '../../../src/feature/improvements/services/policy-budget.ts';
import type { ImprovementPolicy } from '../../../src/feature/swarm-config/types/index.ts';
import type { AnalyzerPort } from '../../../src/feature/improvements/ports/analysis.ts';
import type { AnalysisInput } from '../../../src/feature/improvements/types/analysis.ts';
import { canonical } from '../../../src/feature/improvements/types/canonical.ts';

const databases: Database[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

const limits = {
  cost: 10,
  tokens: 100,
  per_attempt_cost: 2,
  per_attempt_tokens: 20,
  attempts: 1,
  timeout: 10,
  concurrency: 1,
};
const input: AnalysisInput = {
  id: 'analysis',
  repository: '/project',
  pipeline: 'build',
  policyRevision: 'revision',
  patternId: 'pattern',
  facts: [],
};
const guarantee = {
  model: 'bounded',
  upperBound: 2,
  upperBoundTokens: 20,
  timeoutMs: 10_000,
  guaranteed: true,
};

function setup(analyze: AnalyzerPort['analyze'], beforeAdmission?: () => Promise<void>) {
  const database = new Database(':memory:');
  databases.push(database);
  const policy: ImprovementPolicy = {
    mode: 'proposals',
    scope: { level: 'project', repository: '/project', pipeline: 'build' },
    revision: 'revision',
    limits: {
      analysis: limits,
      generation: limits,
      probes: { per_root: 1, per_experiment: 1, per_window: 1, concurrency: 1 },
    },
    history_window: 100,
    min_roots: 2,
    analysis_period: 10,
    cooldown: 10,
    agent: 'claude',
    provider: null,
    model: 'bounded',
    projects: ['/project'],
    pipelines: ['build'],
    changes: ['additional_prompt'],
    origins: {},
    unavailableReason: null,
  };
  let budget: PolicyBudgetService;
  const services = createImprovementsServices({
    database,
    now: () => 100,
    policy: { resolve: () => ({ mode: 'proposals', revision: 'revision' }) },
    analyzer: { guarantee: () => guarantee, analyze },
    reserveAgent: async (request) => {
      await beforeAdmission?.();
      return budget.reserve(request);
    },
  });
  const resolve = vi.fn(() => ({ policy, global: { analysis: limits, generation: limits } }));
  budget = new PolicyBudgetService(services.agentBudget, { resolve }, () => 100);
  const move = (from = '/project', to = '/moved') =>
    database.transaction(() => services.repositoryMove.writeMove(from, to));
  return { database, services, budget, resolve, move };
}

it('also holds the project while a prepared analysis awaits admission', async () => {
  const admission = Promise.withResolvers<void>();
  const analyze = vi.fn<AnalyzerPort['analyze']>(async () => ({
    response: { hypothesis: 'admitted later' },
    cost: 1,
    tokens: 7,
  }));
  const { services, move } = setup(analyze, () => admission.promise);
  const pending = services.analysis.run(input);
  expect(services.analysis.get(input.id)?.status).toBe('prepared');
  expect(() => move()).toThrow('unfinished improvement analysis');
  expect(analyze).not.toHaveBeenCalled();
  admission.resolve();
  expect(await pending).toMatchObject({ status: 'completed' });
  expect(() => move()).not.toThrow();
});

it('rejects moving an active analysis, preserves its delayed paid success, then moves and replays it', async () => {
  const response = Promise.withResolvers<Awaited<ReturnType<AnalyzerPort['analyze']>>>();
  const started = Promise.withResolvers<void>();
  const analyze = vi.fn<AnalyzerPort['analyze']>(() => {
    started.resolve();
    return response.promise;
  });
  const { services, move } = setup(analyze);
  const pending = services.analysis.run(input);
  await started.promise;
  expect(() => move()).toThrow('unfinished improvement analysis');
  expect(services.agentBudget.reservations('/project', input.id)).toHaveLength(1);
  expect(services.agentBudget.reservations('/moved', input.id)).toEqual([]);
  // An unrelated project is not held by this dispatch.
  expect(() => move('/other', '/elsewhere')).not.toThrow();
  response.resolve({ response: { hypothesis: 'paid response' }, cost: 1, tokens: 7 });
  expect(await pending).toMatchObject({
    status: 'completed',
    response: { hypothesis: 'paid response' },
  });
  move();
  expect(await services.analysis.run({ ...input, repository: '/moved' })).toMatchObject({
    status: 'completed',
    response: { hypothesis: 'paid response' },
  });
  expect(analyze).toHaveBeenCalledTimes(1);
  expect(services.agentBudget.reservations('/moved', input.id)[0]).toMatchObject({
    measured: 1,
    measuredTokens: 7,
    finishedAt: 100,
  });
});

it('replays the real policy-budget/v1 reservation after move without another admission or charge', () => {
  const { services, budget, resolve, move } = setup(async () => {
    throw new Error('not dispatched');
  });
  const request = {
    id: input.id,
    repository: input.repository,
    pipeline: input.pipeline,
    policyRevision: input.policyRevision,
    stage: 'analysis' as const,
    attempt: 1,
    fingerprint: canonical([canonical(input), guarantee]),
    upperBound: guarantee.upperBound,
    upperBoundTokens: guarantee.upperBoundTokens,
    guaranteed: true,
  };
  const admitted = budget.reserve(request);
  move();
  const movedRequest = {
    ...request,
    repository: '/moved',
    fingerprint: canonical([canonical({ ...input, repository: '/moved' }), guarantee]),
  };
  const replayed = budget.reserve(movedRequest);
  expect(replayed).toEqual({
    ...admitted,
    repository: '/moved',
    fingerprint: JSON.stringify([
      'policy-budget/v1',
      '/moved',
      request.pipeline,
      request.policyRevision,
      request.stage,
      request.attempt,
      movedRequest.fingerprint,
      request.upperBound,
      request.upperBoundTokens,
      true,
    ]),
  });
  expect(budget.reserve(movedRequest)).toEqual(replayed);
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(services.agentBudget.reservations('/project', input.id)).toEqual([]);
  expect(services.agentBudget.reservations('/moved', input.id)).toHaveLength(1);
  expect(services.agentBudget.usage('analysis', 100, '/moved')).toMatchObject({
    charged: 2,
    chargedTokens: 20,
    active: 1,
  });
});
