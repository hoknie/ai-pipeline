import { expect, it } from 'vitest';
import { Database } from '../../src/platform/sqlite/index.ts';
import { createImprovementsServices } from '../../src/feature/improvements/services/index.ts';
import { improvementQuotas } from '../../src/app/improvements/research/quotas.ts';
import type { ConfigService } from '../../src/feature/swarm-config/services/index.ts';
import type { RunsServices } from '../../src/feature/runs/services/index.ts';

it.each([
  { costs: [0.6, 0.1], limit: 0.1, nextAt: 86401100 },
  { costs: [0.7, 0.1], limit: 0.8, nextAt: 86401000 },
])(
  'uses consistent decimal-cost exhaustion and expiry precision: $costs / $limit',
  ({ costs, limit, nextAt }) => {
    const database = new Database(':memory:');
    try {
      const services = createImprovementsServices({
        database,
        now: () => 1000,
        policy: { resolve: () => ({ mode: 'automatic_probes', revision: 'p' }) },
      });
      const stage = { cost: 1, tokens: 100, concurrency: 2 };
      const limits = {
        analysis: stage,
        generation: stage,
        probes: { per_window: 2, concurrency: 2 },
      };
      const config = {
        improvementSettings: () => ({ effective: { limits } }),
        resolveImprovementPolicy: () => ({ limits }),
      } as unknown as ConfigService;
      const runs = {
        probes: { quotaUsage: () => ({ runs: 0, active: 0, nextAt: null, windowLimit: 2 }) },
      } as unknown as RunsServices;
      for (const [index, cost] of costs.entries()) {
        const id = `decimal-${index}`;
        services.agentBudget.reserve({
          id,
          repository: '/project',
          stage: 'analysis',
          attempt: 1,
          fingerprint: id,
          now: 1000 + index * 100,
          timeoutMs: 1000,
          upperBound: cost,
          upperBoundTokens: 10,
          guaranteed: true,
          limits: {
            global24h: 1,
            project24h: 1,
            global24hTokens: 100,
            project24hTokens: 100,
            globalSlots: 2,
            projectSlots: 2,
            maxAttempts: 2,
            maxTimeoutMs: 1000,
            perAttempt: 1,
            perAttemptTokens: 10,
          },
        });
        services.agentBudget.finish(id, 'analysis', 1, 1200, cost, 10);
      }
      stage.cost = limit;
      const quotas = improvementQuotas(config, services.agentBudget, runs, () => 1300)('/project');
      for (const scope of ['global', 'project']) {
        expect(quotas).toContainEqual(
          expect.objectContaining({
            stage: 'analysis',
            scope,
            unit: 'cost',
            remaining: 0,
            nextAt,
            reason: 'quota_exhausted',
          }),
        );
      }
    } finally {
      database.close();
    }
  },
);

it('projects owner-wide ceilings independently of a free project and preserves null versus zero', () => {
  const database = new Database(':memory:');
  try {
    const services = createImprovementsServices({
      database,
      now: () => 1000,
      policy: { resolve: () => ({ mode: 'automatic_probes', revision: 'p' }) },
    });
    const budget = {
      cost: 5,
      tokens: 100,
      per_attempt_cost: 5,
      per_attempt_tokens: 100,
      attempts: 2,
      timeout: 60,
      concurrency: 2,
    };
    const limits = {
      analysis: budget,
      generation: budget,
      probes: { per_root: 12, per_experiment: 12, per_window: 24, concurrency: 2 },
    };
    const config = {
      improvementSettings: () => ({ effective: { limits } }),
      resolveImprovementPolicy: () => ({ limits }),
    } as unknown as ConfigService;
    const runs = {
      probes: {
        quotaUsage: (repository: string | null) => ({
          runs: repository === null ? 24 : 0,
          active: 0,
          nextAt: repository === null ? 86401000 : null,
          windowLimit: 24,
        }),
      },
    } as unknown as RunsServices;
    const reserve = (id: string, cost: number, now = 1000) =>
      services.agentBudget.reserve({
        id,
        repository: '/other',
        stage: 'analysis',
        attempt: 1,
        fingerprint: id,
        now,
        timeoutMs: 1000,
        upperBound: cost,
        upperBoundTokens: 50,
        guaranteed: true,
        limits: {
          global24h: 20,
          project24h: 20,
          global24hTokens: 1000,
          project24hTokens: 1000,
          globalSlots: 4,
          projectSlots: 4,
          maxAttempts: 2,
          maxTimeoutMs: 1000,
          perAttempt: 5,
          perAttemptTokens: 100,
        },
      });
    reserve('unknown-cost', 5);
    services.agentBudget.finish('unknown-cost', 'analysis', 1, 1100, null, 0);
    const read = improvementQuotas(config, services.agentBudget, runs, () => 1200);
    expect(read('/project', 'build')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stage: 'analysis',
          scope: 'global',
          unit: 'cost',
          limit: 5,
          reserved: 5,
          measured: null,
          remaining: 0,
          nextAt: 86401000,
          reason: 'quota_exhausted',
        }),
        expect.objectContaining({
          stage: 'analysis',
          scope: 'global',
          unit: 'tokens',
          reserved: 0,
          measured: 0,
          remaining: 100,
        }),
        expect.objectContaining({
          stage: 'analysis',
          scope: 'project',
          unit: 'cost',
          reserved: 0,
          measured: 0,
          remaining: 5,
        }),
        expect.objectContaining({ stage: 'probes', scope: 'global', unit: 'runs', remaining: 0 }),
        expect.objectContaining({ stage: 'probes', scope: 'project', unit: 'runs', remaining: 24 }),
      ]),
    );
    reserve('known', 1, 1100);
    services.agentBudget.finish('known', 'analysis', 1, 1200, 1, 10);
    expect(read('/project')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stage: 'analysis',
          scope: 'global',
          unit: 'cost',
          measured: null,
          reserved: 5,
        }),
        expect.objectContaining({
          stage: 'analysis',
          scope: 'global',
          unit: 'tokens',
          measured: 10,
        }),
      ]),
    );
    expect(JSON.stringify(read('/project'))).not.toContain('/other');
    budget.cost = 1;
    budget.tokens = 5;
    limits.probes.per_window = 10;
    expect(read('/project')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stage: 'analysis',
          scope: 'global',
          unit: 'cost',
          remaining: 0,
          nextAt: 86401100,
        }),
        // The earlier finished call measured zero tokens: its expiry cannot release any tokens.
        expect.objectContaining({
          stage: 'analysis',
          scope: 'global',
          unit: 'tokens',
          remaining: 0,
          nextAt: 86401100,
        }),
        expect.objectContaining({
          stage: 'probes',
          scope: 'global',
          unit: 'runs',
          remaining: 0,
          nextAt: null,
        }),
      ]),
    );
  } finally {
    database.close();
  }
});
