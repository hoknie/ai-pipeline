import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { GenerationCallRepository } from '../../../src/feature/improvements/repositories/generation-call.ts';
import { AgentBudgetRepository } from '../../../src/feature/improvements/repositories/agent-budget.ts';
import { AgentBudgetService } from '../../../src/feature/improvements/services/agent-budget.ts';
import { PolicyBudgetService } from '../../../src/feature/improvements/services/policy-budget.ts';
import { GenerationCallService } from '../../../src/feature/improvements/services/generation/call.ts';
import type { GeneratorPort } from '../../../src/feature/improvements/ports/generation.ts';
import type { GenerationCallInput } from '../../../src/feature/improvements/types/generation-call.ts';
import type { AnalyzerGuarantee } from '../../../src/feature/improvements/types/analysis.ts';
import type { ImprovementPolicy } from '../../../src/feature/swarm-config/types/index.ts';
import { generationFingerprint } from '../../../src/feature/improvements/services/generation/call-guards.ts';
import { AppError, unavailable } from '../../../src/platform/errors/index.ts';

const bound: AnalyzerGuarantee = {
  model: 'fake',
  upperBound: 2,
  upperBoundTokens: 20,
  timeoutMs: 50,
  guaranteed: true,
};
const input: GenerationCallInput = {
  id: 'prepare:h1',
  repository: '/a',
  pipeline: 'p',
  policyRevision: 'rev',
  patternId: 'retry',
  facts: {},
  baseSnapshot: 'frozen',
  hypothesis: { id: 'h1' } as GenerationCallInput['hypothesis'],
};
const limits = {
  cost: 2,
  tokens: 20,
  per_attempt_cost: 2,
  per_attempt_tokens: 20,
  attempts: 1,
  timeout: 1,
  concurrency: 1,
};
const policy: ImprovementPolicy = {
  mode: 'automatic_probes',
  scope: { level: 'project', repository: '/a', pipeline: 'p' },
  revision: 'rev',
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
  model: 'fake',
  projects: ['/a'],
  pipelines: ['p'],
  changes: ['additional_prompt'],
  origins: {},
  unavailableReason: null,
};
const databases: Database[] = [];
const directories: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  databases.splice(0).forEach((db) => db.close());
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

function setup(
  path = ':memory:',
  options: { project?: Partial<typeof limits>; global?: Partial<typeof limits> } = {},
) {
  const db = new Database(path);
  databases.push(db);
  const repository = new GenerationCallRepository(db);
  const budget = new AgentBudgetService(db, new AgentBudgetRepository(db));
  const reserveAgent = new PolicyBudgetService(
    budget,
    {
      resolve: (scope) => ({
        policy: {
          ...policy,
          scope,
          limits: { ...policy.limits, generation: { ...limits, ...options.project } },
        },
        global: { analysis: limits, generation: { ...limits, ...options.global } },
      }),
    },
    () => 1000,
  );
  const generate = vi.fn<GeneratorPort['generate']>(async () => ({
    response: { schemaVersion: 1 },
    cost: 1,
    tokens: 7,
  }));
  const guarantee = vi.fn<GeneratorPort['guarantee']>(() => bound);
  const generator = { generate, guarantee };
  const service = new GenerationCallService(
    repository,
    reserveAgent,
    budget,
    generator,
    () => 1001,
  );
  return { db, repository, budget, reserveAgent, generate, guarantee, generator, service };
}

it('journals generation before paid dispatch, reserves only generation and replays a single result', async () => {
  const { service, generate, budget, repository } = setup();
  generate.mockImplementation(async (request) => {
    expect(request.maxOutputBytes).toBe(65_536);
    expect(repository.get(input.id)).toMatchObject({ status: 'running', model: 'fake' });
    expect(budget.get(input.id, 'generation', 1)).toMatchObject({
      reserved: 2,
      reservedTokens: 20,
      finishedAt: null,
    });
    expect(budget.get(input.id, 'analysis', 1)).toBeNull();
    return { response: { schemaVersion: 1 }, cost: 1, tokens: 7 };
  });
  const [first, second] = await Promise.all([service.run(input), service.run(input)]);
  expect(first).toEqual(second);
  expect(first.status).toBe('completed');
  expect(await service.run(input)).toEqual(first);
  expect(service.model(input.id)).toBe('fake');
  expect(generate).toHaveBeenCalledTimes(1);
  expect(budget.get(input.id, 'generation', 1)).toMatchObject({ measured: 1, measuredTokens: 7 });
  expect(() => service.run({ ...input, baseSnapshot: 'other' })).toThrow('Conflicting');
});

it('closes an unsent reservation at zero usage when the second guard throws', async () => {
  const { service, generate, budget } = setup();
  const guard = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new Error('state read failed'));
  expect(await service.run(input, undefined, guard)).toMatchObject({
    status: 'refused',
    reason: { code: 'improvements.generation_guard_failed' },
  });
  expect(generate).not.toHaveBeenCalled();
  expect(budget.get(input.id, 'generation', 1)).toMatchObject({
    measured: 0,
    measuredTokens: 0,
    finishedAt: 1001,
  });
  expect(budget.usage('generation', 1001)).toMatchObject({
    active: 0,
    charged: 0,
    chargedTokens: 0,
  });
  expect((await service.run(input)).status).toBe('completed');
  expect(generate).toHaveBeenCalledTimes(1);
});

it.each([null, { ...bound, guaranteed: false }, { ...bound, timeoutMs: Infinity }])(
  'fails closed without a guaranteed bound (%j)',
  async (capability) => {
    const { service, guarantee, generate, budget } = setup();
    guarantee.mockReturnValue(capability);
    expect((await service.run(input)).status).toBe('unavailable');
    expect(generate).not.toHaveBeenCalled();
    expect(budget.get(input.id, 'generation', 1)).toBeNull();
  },
);

it.each([
  ['project', 'cost', 1],
  ['global', 'cost', 1],
  ['project', 'tokens', 19],
  ['global', 'tokens', 19],
] as const)('enforces independent %s generation %s ceiling', async (scope, dimension, ceiling) => {
  const { service, generate } = setup(':memory:', { [scope]: { [dimension]: ceiling } });
  expect(await service.run(input)).toMatchObject({
    status: 'refused',
    reason: { code: 'improvements.budget_exhausted', scope },
  });
  expect(generate).not.toHaveBeenCalled();
});

it.each(['project', 'global'] as const)(
  'enforces %s generation attempt limit before dispatch',
  async (scope) => {
    const { service, generate } = setup(':memory:', { [scope]: { attempts: 0 } });
    expect((await service.run(input)).status).toBe('refused');
    expect(generate).not.toHaveBeenCalled();
  },
);

it('does not consume or inherit analysis concurrency; concurrent generation is refused', async () => {
  const { service, reserveAgent, generate } = setup();
  reserveAgent.reserve({
    ...input,
    stage: 'analysis',
    attempt: 1,
    fingerprint: 'analysis',
    upperBound: 2,
    upperBoundTokens: 20,
    guaranteed: true,
  });
  let stop!: () => void;
  generate.mockImplementation(
    () =>
      new Promise((resolve) => {
        stop = () => resolve({ response: {}, cost: 1, tokens: 7 });
      }),
  );
  const pending = service.run(input);
  await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1), { interval: 1 });
  expect(await service.run({ ...input, id: 'prepare:h2' })).toMatchObject({
    status: 'refused',
    reason: { code: 'improvements.budget_slots' },
  });
  stop();
  expect((await pending).status).toBe('completed');
});

it('aborts timeout, keeps both unknown usage bounds and never buys a second attempt', async () => {
  vi.useFakeTimers();
  const { service, generate, budget } = setup();
  let signal: AbortSignal | undefined;
  generate.mockImplementation((_request, abort) => {
    signal = abort;
    return new Promise(() => {});
  });
  const pending = service.run(input);
  await vi.advanceTimersByTimeAsync(50);
  expect(await pending).toMatchObject({
    status: 'unknown',
    reason: { code: 'improvements.generation_timeout' },
  });
  expect(signal?.aborted).toBe(true);
  expect(budget.usage('generation', 1001)).toMatchObject({
    active: 0,
    charged: 2,
    chargedTokens: 20,
    unknown: 1,
    unknownTokens: 1,
  });
  await service.run(input);
  expect(generate).toHaveBeenCalledTimes(1);
});

it('recovers durable interrupted attempts across reopen without retry or releasing a live reservation', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aip-generation-'));
  directories.push(directory);
  const path = join(directory, 'state.db');
  const first = setup(path);
  first.repository.claim({
    id: input.id,
    fingerprint: generationFingerprint(input),
    status: 'running',
    model: 'fake',
  });
  first.reserveAgent.reserve({
    ...input,
    stage: 'generation',
    attempt: 1,
    fingerprint: 'crashed',
    upperBound: 2,
    upperBoundTokens: 20,
    guaranteed: true,
  });
  first.db.close();
  databases.splice(databases.indexOf(first.db), 1);
  const reopened = setup(path);
  expect(reopened.service.recover()).toMatchObject([{ status: 'unknown' }]);
  expect((await reopened.service.run(input)).status).toBe('unknown');
  expect(reopened.generate).not.toHaveBeenCalled();
  expect(reopened.budget.usage('generation', 1001).active).toBe(1);
});

it('rechecks freshness after async admission and zero settles the unsent call', async () => {
  const { service, generate, budget } = setup();
  const guard = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect(await service.run(input, undefined, guard)).toMatchObject({
    status: 'refused',
    reason: { code: 'improvements.generation_stale' },
  });
  expect(generate).not.toHaveBeenCalled();
  expect(budget.get(input.id, 'generation', 1)).toMatchObject({ measured: 0, measuredTokens: 0 });
});

it('retries a cancelled pre-send intent without retaining its zero-settled reservation', async () => {
  const { service, generate, budget } = setup();
  const controller = new AbortController();
  let checks = 0;
  const guard = () => {
    if (++checks === 2) controller.abort();
    return true;
  };
  expect(await service.run(input, controller.signal, guard)).toMatchObject({
    status: 'refused',
    reason: { code: 'improvements.generation_aborted' },
  });
  expect(generate).not.toHaveBeenCalled();
  expect(budget.get(input.id, 'generation', 1)).toMatchObject({ measured: 0, measuredTokens: 0 });
  expect((await service.run(input)).status).toBe('completed');
  expect(generate).toHaveBeenCalledTimes(1);
});

it('does not dispatch after another worker recovers ownership while admission awaits', async () => {
  const { repository, reserveAgent, budget, generator, generate, service } = setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = new GenerationCallService(
    repository,
    {
      reserve: async (request) => {
        await gate;
        return reserveAgent.reserve(request);
      },
    },
    budget,
    generator,
    () => 1001,
  );
  const pending = first.run(input);
  expect(service.recover()).toMatchObject([{ status: 'unknown' }]);
  release();
  expect((await pending).status).toBe('unknown');
  expect(generate).not.toHaveBeenCalled();
  expect(budget.usage('generation', 1001).active).toBe(0);
});

it('honors a smaller requested output ceiling and keeps missing usage unknown', async () => {
  const { service, generate, budget } = setup();
  generate.mockResolvedValue({ response: 'x'.repeat(100), cost: 0, tokens: null });
  expect(await service.run({ ...input, maxOutputBytes: 10 })).toMatchObject({
    status: 'failed',
    reason: { code: 'improvements.generation_output_limit' },
  });
  expect(budget.get(input.id, 'generation', 1)).toMatchObject({
    measured: 0,
    measuredTokens: null,
  });
});

it('lazily expires recovered unknown reservations before admitting another intent, retaining charges', async () => {
  const { repository, reserveAgent, budget, generator, generate } = setup();
  let now = 1001;
  const service = new GenerationCallService(repository, reserveAgent, budget, generator, () => now);
  repository.claim({ id: input.id, fingerprint: generationFingerprint(input), status: 'running' });
  reserveAgent.reserve({
    ...input,
    stage: 'generation',
    attempt: 1,
    fingerprint: 'crashed',
    upperBound: 2,
    upperBoundTokens: 20,
    guaranteed: true,
  });
  service.recover();
  expect(budget.usage('generation', now).active).toBe(1);
  now = 2000;
  expect(await service.run({ ...input, id: 'next' })).toMatchObject({
    status: 'refused',
    reason: { code: 'improvements.budget_unknown' },
  });
  expect(budget.usage('generation', now)).toMatchObject({
    active: 0,
    charged: 2,
    chargedTokens: 20,
    unknown: 1,
    unknownTokens: 1,
  });
  expect((await service.run(input)).status).toBe('unknown');
  expect(generate).not.toHaveBeenCalled();
});

it('settles paid malformed output with the valid envelope usage and an explicit rejection', async () => {
  const { service, generate, budget } = setup();
  generate.mockRejectedValue(
    new AppError('invalid', 'Malformed result JSON', {
      code: 'improvements.generation_output_invalid',
      cause: { cost: 0.25, tokens: 12 },
    }),
  );
  expect(await service.run(input)).toMatchObject({
    status: 'failed',
    reason: { code: 'improvements.generation_output_invalid' },
  });
  expect(budget.get(input.id, 'generation', 1)).toMatchObject({
    measured: 0.25,
    measuredTokens: 12,
  });
  await service.run(input);
  expect(generate).toHaveBeenCalledTimes(1);
});

it('zero settles a proven pre-send loss of native bounds', async () => {
  const { service, generate, budget } = setup();
  generate.mockRejectedValue(unavailable('improvements.budget_unbounded', 'Version changed'));
  expect(await service.run(input)).toMatchObject({
    status: 'failed',
    reason: { code: 'improvements.budget_unbounded' },
  });
  expect(budget.get(input.id, 'generation', 1)).toMatchObject({ measured: 0, measuredTokens: 0 });
  expect(budget.usage('generation', 1001)).toMatchObject({
    active: 0,
    charged: 0,
    chargedTokens: 0,
  });
});

it('can re-evaluate unavailable capabilities without an old reservation blocking dispatch', async () => {
  const { service, guarantee, generate } = setup();
  guarantee.mockReturnValueOnce(null);
  expect((await service.run(input)).status).toBe('unavailable');
  expect((await service.run(input)).status).toBe('completed');
  expect(generate).toHaveBeenCalledTimes(1);
});

it('journals a digest of a large local baseline rather than counting or retaining it as model input', async () => {
  const { service, repository } = setup();
  const large = { ...input, baseSnapshot: 'private-local-snapshot'.repeat(10_000) };
  expect((await service.run(large)).status).toBe('completed');
  expect(repository.get(input.id)?.fingerprint).not.toContain('private-local-snapshot');
  expect(repository.get(input.id)!.fingerprint.length).toBeLessThan(1000);
  expect(() => service.run({ ...large, baseSnapshot: `${large.baseSnapshot}changed` })).toThrow(
    'Conflicting',
  );
});
