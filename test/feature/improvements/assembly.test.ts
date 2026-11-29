import { expect, it } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { createImprovements } from '../../../src/app/improvements/create.ts';
import type { ConfigService } from '../../../src/feature/swarm-config/services/index.ts';
import { resolveImprovementPolicy } from '../../../src/feature/swarm-config/services/improvements/resolve.ts';
import type { ImprovementSettings } from '../../../src/feature/swarm-config/types/index.ts';

it('does not expose the raw reserve primitive from the assembled production service', async () => {
  const database = new Database(':memory:');
  const budget = { cost: 1, tokens: 100, per_attempt_cost: 1, per_attempt_tokens: 100 };
  const settings: ImprovementSettings = {
    mode: 'automatic_probes',
    projects: ['/repo'],
    pipelines: ['p'],
    changes: ['additional_prompt'],
    agent: 'claude',
    model: 'model',
    analysis: budget,
    generation: budget,
  };
  const policy = resolveImprovementPolicy(
    settings,
    settings,
    { level: 'project', repository: '/repo', pipeline: 'p' },
    () => true,
  );
  const config = {
    resolveImprovementPolicy: () => policy,
    improvementSettings: () => ({ effective: policy }),
  } as unknown as ConfigService;
  try {
    const services = createImprovements(
      database,
      config,
      () => 1234,
      () => () => true,
      async () => () => true,
    );
    expect('reserve' in services.agentBudget).toBe(false);
    const request = {
      id: 'intent',
      repository: '/repo',
      pipeline: 'p',
      policyRevision: policy.revision,
      stage: 'analysis' as const,
      attempt: 1,
      fingerprint: 'plan',
      upperBound: 0.5,
      upperBoundTokens: 50,
      guaranteed: true,
    };
    const spoofed = { ...request, now: 0 };
    await expect(services.reserveAgent(spoofed)).rejects.toThrow('server-owned');
    const reserved = await services.reserveAgent(request);
    expect(reserved.admittedAt).toBe(1234);
    expect(services.agentBudget.get('intent', 'analysis', 1)).toEqual(reserved);
    expect(services.agentBudget.finish('intent', 'analysis', 1, 1235, 0, 0).finishedAt).toBe(1235);
  } finally {
    database.close();
  }
});
