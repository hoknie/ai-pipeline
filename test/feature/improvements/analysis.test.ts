import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { IMPROVEMENT_ANALYSIS_MIGRATION } from '../../../src/platform/sqlite/improvements/analysis-migration.ts';
import { AnalysisRepository } from '../../../src/feature/improvements/repositories/analysis.ts';
import { AgentBudgetRepository } from '../../../src/feature/improvements/repositories/agent-budget.ts';
import { AgentBudgetService } from '../../../src/feature/improvements/services/agent-budget.ts';
import { PolicyBudgetService } from '../../../src/feature/improvements/services/policy-budget.ts';
import { AnalysisService } from '../../../src/feature/improvements/services/analysis.ts';
import type { AnalyzerPort } from '../../../src/feature/improvements/ports/analysis.ts';
import type {
  AnalysisInput,
  AnalyzerGuarantee,
} from '../../../src/feature/improvements/types/analysis.ts';
import type { ImprovementPolicy } from '../../../src/feature/swarm-config/types/index.ts';
import { canonical } from '../../../src/feature/improvements/types/canonical.ts';
import { AgentBudgetError } from '../../../src/feature/improvements/types/budget-error.ts';
import { unavailable } from '../../../src/platform/errors/index.ts';

const bound: AnalyzerGuarantee = {
  model: 'fake-bounded',
  upperBound: 2,
  upperBoundTokens: 20,
  timeoutMs: 50,
  guaranteed: true,
};
const input: AnalysisInput = {
  id: 'improvement-1',
  repository: '/a',
  pipeline: 'p',
  policyRevision: 'rev',
  patternId: 'retry',
  facts: { roots: ['r1', 'r2'], count: 2 },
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
  mode: 'proposals',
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

function setup(path = ':memory:', now = () => 1001) {
  const db = new Database(path);
  databases.push(db);
  // Parent registers the independent migration in the shared production migration list.
  const installed = db
    .prepare("SELECT name FROM sqlite_master WHERE name = 'improvement_analysis_dispatches'")
    .get();
  if (!installed) db.exec(IMPROVEMENT_ANALYSIS_MIGRATION);
  const repository = new AnalysisRepository(db);
  const budget = new AgentBudgetService(db, new AgentBudgetRepository(db));
  const reserveAgent = new PolicyBudgetService(
    budget,
    {
      resolve: () => ({ policy, global: { analysis: limits, generation: limits } }),
    },
    () => now() - 1,
  );
  const analyze = vi.fn<AnalyzerPort['analyze']>(async () => ({
    response: { hypothesis: 'h' },
    cost: 1,
    tokens: 7,
  }));
  const guarantee = vi.fn<AnalyzerPort['guarantee']>(() => bound);
  const analyzer = { guarantee, analyze };
  const service = new AnalysisService(repository, reserveAgent, budget, analyzer, now);
  return { db, repository, budget, reserveAgent, analyze, guarantee, analyzer, service };
}

it('reserves the policy budget before sending, settles actual independent usage and replays once', async () => {
  const { service, analyze, budget, guarantee } = setup();
  analyze.mockImplementation(async (request, signal) => {
    expect(budget.get(input.id, 'analysis', 1)).toMatchObject({
      reserved: 2,
      reservedTokens: 20,
      finishedAt: null,
    });
    expect(signal.aborted).toBe(false);
    expect(request.maxOutputBytes).toBe(65_536);
    return { response: { hypothesis: 'h' }, cost: 1, tokens: 7 };
  });
  const [first, concurrent] = await Promise.all([service.run(input), service.run(input)]);
  expect(first).toEqual(concurrent);
  expect(first).toMatchObject({ status: 'completed', response: { hypothesis: 'h' } });
  expect(await service.run(input)).toEqual(first);
  expect(analyze).toHaveBeenCalledTimes(1);
  expect(guarantee).toHaveBeenCalledTimes(1);
  expect(budget.get(input.id, 'analysis', 1)).toMatchObject({
    measured: 1,
    measuredTokens: 7,
    finishedAt: 1001,
  });
  expect(() => service.run({ ...input, facts: [] })).toThrow('conflicting');
});

it('settles a typed local input refusal at zero and leaves the full budget for another intent', async () => {
  const { service, analyze, budget } = setup();
  analyze.mockRejectedValueOnce(unavailable('improvements.analysis_input', 'Prompt too large'));
  const result = await service.run(input);
  expect(result).toMatchObject({
    status: 'failed',
    reason: { code: 'improvements.analysis_input' },
  });
  expect(budget.get(input.id, 'analysis', 1)).toMatchObject({
    measured: 0,
    measuredTokens: 0,
    finishedAt: 1001,
  });
  expect(budget.usage('analysis', 1001)).toMatchObject({
    active: 0,
    charged: 0,
    chargedTokens: 0,
    unknown: 0,
    unknownTokens: 0,
  });
  expect(await service.run(input)).toEqual(result);
  expect(await service.run({ ...input, id: 'valid-next' })).toMatchObject({ status: 'completed' });
  expect(analyze).toHaveBeenCalledTimes(2);
});

it.each([null, { ...bound, guaranteed: false }, { ...bound, upperBoundTokens: Infinity }])(
  'fails closed for unavailable/unbounded models without reservation or a retry every tick (%j)',
  async (capability) => {
    const { service, guarantee, analyze, budget } = setup();
    guarantee.mockReturnValue(capability);
    const result = await service.run(input);
    expect(result).toMatchObject({
      status: 'unavailable',
      reason: {
        code:
          capability === null
            ? 'improvements.analysis_model_unavailable'
            : 'improvements.budget_unbounded',
      },
    });
    guarantee.mockReturnValue(bound);
    expect(await service.run(input)).toEqual(result);
    expect(analyze).not.toHaveBeenCalled();
    expect(budget.get(input.id, 'analysis', 1)).toBeNull();
  },
);

it('persists quota refusal, does not send, and does not try again on subsequent ticks', async () => {
  const { service, reserveAgent, analyze } = setup();
  reserveAgent.reserve({
    id: 'other',
    repository: '/a',
    pipeline: 'p',
    policyRevision: 'rev',
    stage: 'analysis',
    attempt: 1,
    fingerprint: 'other',
    upperBound: 2,
    upperBoundTokens: 20,
    guaranteed: true,
  });
  const result = await service.run(input);
  expect(result).toMatchObject({
    status: 'refused',
    reason: { code: 'improvements.budget_slots', limit: 1, used: 1 },
  });
  expect(await service.run(input)).toEqual(result);
  expect(analyze).not.toHaveBeenCalled();
});

it.each([
  { cost: 2, tokens: 0 },
  { cost: 0, tokens: 20 },
])(
  'refuses exhausted independent cost/token budgets before any provider call (%j)',
  async ({ cost, tokens }) => {
    const { service, reserveAgent, budget, analyze } = setup();
    reserveAgent.reserve({
      id: 'spent',
      repository: '/a',
      pipeline: 'p',
      policyRevision: 'rev',
      stage: 'analysis',
      attempt: 1,
      fingerprint: 'spent',
      upperBound: 2,
      upperBoundTokens: 20,
      guaranteed: true,
    });
    budget.finish('spent', 'analysis', 1, 1001, cost, tokens);
    const result = await service.run(input);
    expect(result).toMatchObject({
      status: 'refused',
      reason: { code: 'improvements.budget_exhausted' },
    });
    expect(await service.run(input)).toEqual(result);
    expect(analyze).not.toHaveBeenCalled();
  },
);

it('aborts on finite timeout, releases the slot and retains unknown cost and token reservations', async () => {
  vi.useFakeTimers();
  const { service, analyze, budget } = setup();
  let signal: AbortSignal | undefined;
  analyze.mockImplementation((_request, abort) => {
    signal = abort;
    return new Promise(() => {});
  });
  const work = service.run(input);
  await vi.advanceTimersByTimeAsync(50);
  expect(await work).toMatchObject({
    status: 'unknown',
    reason: { code: 'improvements.analysis_timeout' },
  });
  expect(signal?.aborted).toBe(true);
  expect(budget.usage('analysis', 1001)).toMatchObject({
    active: 0,
    charged: 2,
    chargedTokens: 20,
    unknown: 1,
    unknownTokens: 1,
  });
  await service.run(input);
  expect(analyze).toHaveBeenCalledTimes(1);
});

it('recovers an interrupted dispatch across close/reopen as unknown without sending again', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aip-analysis-'));
  directories.push(directory);
  const path = join(directory, 'state.db');
  const first = setup(path);
  first.repository.claim({ id: input.id, fingerprint: canonical(input), status: 'running' });
  first.reserveAgent.reserve({
    id: input.id,
    repository: '/a',
    pipeline: 'p',
    policyRevision: 'rev',
    stage: 'analysis',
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
  expect(await reopened.service.run(input)).toMatchObject({ status: 'unknown' });
  expect(reopened.analyze).not.toHaveBeenCalled();
  expect(reopened.budget.get(input.id, 'analysis', 1)).toMatchObject({
    finishedAt: null,
    measured: null,
    measuredTokens: null,
  });
});

it('recovers a pre-reservation intent and never resends an orphaned existing budget intent', async () => {
  const { service, repository, analyze, reserveAgent } = setup();
  repository.claim({ id: input.id, fingerprint: canonical(input), status: 'prepared' });
  expect(await service.run(input)).toMatchObject({ status: 'unknown' });
  reserveAgent.reserve({
    id: 'orphan',
    repository: '/a',
    pipeline: 'p',
    policyRevision: 'rev',
    stage: 'analysis',
    attempt: 1,
    fingerprint: 'orphan',
    upperBound: 2,
    upperBoundTokens: 20,
    guaranteed: true,
  });
  expect(await service.run({ ...input, id: 'orphan' })).toMatchObject({ status: 'unknown' });
  expect(analyze).not.toHaveBeenCalled();
});

it('bounds output and keeps invalid or absent usage unknown independently', async () => {
  const { service, analyze, budget } = setup();
  analyze.mockResolvedValue({ response: 'x'.repeat(65_537), cost: 0, tokens: null });
  expect(await service.run(input)).toMatchObject({
    status: 'failed',
    reason: { code: 'improvements.analysis_output_limit' },
  });
  expect(budget.get(input.id, 'analysis', 1)).toMatchObject({ measured: 0, measuredTokens: null });
});

it('awaits asynchronous admission and aborts a running provider on shutdown', async () => {
  const { repository, reserveAgent, budget, analyzer, analyze } = setup();
  let admit: (() => void) | undefined;
  const admission = new Promise<void>((resolve) => {
    admit = resolve;
  });
  const service = new AnalysisService(
    repository,
    {
      reserve: async (request) => {
        await admission;
        return reserveAgent.reserve(request);
      },
    },
    budget,
    analyzer,
    () => 1001,
  );
  let signal: AbortSignal | undefined;
  let started: (() => void) | undefined;
  const start = new Promise<void>((resolve) => {
    started = resolve;
  });
  analyze.mockImplementation((_request, abort) => {
    signal = abort;
    started!();
    return new Promise((_resolve, reject) => {
      abort.addEventListener('abort', () => reject(new Error('stopped')), { once: true });
    });
  });
  const shutdown = new AbortController();
  const pending = service.run(input, shutdown.signal);
  expect(analyze).not.toHaveBeenCalled();
  admit!();
  await start;
  shutdown.abort();
  expect(await pending).toMatchObject({
    status: 'unknown',
    reason: { code: 'improvements.analysis_aborted' },
  });
  expect(signal?.aborted).toBe(true);
  expect(service.get(input.id)).toMatchObject({ status: 'unknown' });
  expect(service.get(input.id)).not.toHaveProperty('fingerprint');
  expect(budget.usage('analysis', 1001).active).toBe(0);
});

it('keeps a recovered active call in concurrency until its guaranteed deadline', async () => {
  const { repository, reserveAgent, budget, analyzer, analyze, service } = setup();
  let now = 1001;
  let stop: (() => void) | undefined;
  analyze.mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        stop = () => reject(new Error('stopped'));
      }),
  );
  const work = service.run(input);
  await vi.waitFor(() => expect(analyze).toHaveBeenCalledTimes(1), { interval: 1 });
  const recovered = new AnalysisService(repository, reserveAgent, budget, analyzer, () => now);
  expect(recovered.recover()).toMatchObject([{ status: 'unknown' }]);
  expect(budget.usage('analysis', now).active).toBe(1);
  expect(await recovered.run({ ...input, id: 'second-signature' })).toMatchObject({
    status: 'refused',
    reason: { code: 'improvements.budget_slots' },
  });
  expect(analyze).toHaveBeenCalledTimes(1);
  now = 2000;
  recovered.recover();
  expect(budget.usage('analysis', now).active).toBe(0);
  stop!();
  await work;
});

it('rechecks durable dispatch ownership after asynchronous reservation', async () => {
  const { repository, reserveAgent, budget, analyzer, analyze } = setup();
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = new AnalysisService(
    repository,
    {
      reserve: async (request) => {
        await gate;
        return reserveAgent.reserve(request);
      },
    },
    budget,
    analyzer,
    () => 1001,
  );
  const second = new AnalysisService(repository, reserveAgent, budget, analyzer, () => 1001);
  const pending = first.run(input);
  expect(second.recover()).toMatchObject([{ status: 'unknown' }]);
  release!();
  expect(await pending).toMatchObject({ status: 'unknown' });
  expect(analyze).not.toHaveBeenCalled();
  expect(budget.usage('analysis', 1001).active).toBe(0);
});

it('does not release a cancelled call until the adapter confirms stopping', async () => {
  const { service, analyze, budget } = setup();
  let stopped: (() => void) | undefined;
  analyze.mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        stopped = () => reject(new Error('stopped'));
      }),
  );
  const controller = new AbortController();
  const work = service.run(input, controller.signal);
  await vi.waitFor(() => expect(analyze).toHaveBeenCalledTimes(1), { interval: 1 });
  controller.abort();
  expect(budget.usage('analysis', 1001).active).toBe(1);
  stopped!();
  expect(await work).toMatchObject({ status: 'unknown' });
  expect(budget.usage('analysis', 1001).active).toBe(0);
});

it('does not send when shutdown happens while awaiting admission', async () => {
  const { repository, reserveAgent, budget, analyzer, analyze } = setup();
  const shutdown = new AbortController();
  const service = new AnalysisService(
    repository,
    {
      reserve: async (request) => {
        shutdown.abort();
        return reserveAgent.reserve(request);
      },
    },
    budget,
    analyzer,
    () => 1001,
  );
  expect(await service.run(input, shutdown.signal)).toMatchObject({
    status: 'refused',
    reason: { code: 'improvements.analysis_aborted' },
  });
  expect(analyze).not.toHaveBeenCalled();
  expect(budget.usage('analysis', 1001)).toMatchObject({
    active: 0,
    charged: 0,
    chargedTokens: 0,
    unknown: 0,
    unknownTokens: 0,
  });
  const other = new AnalysisService(repository, reserveAgent, budget, analyzer, () => 1001);
  expect(await other.run({ ...input, id: 'another-signature' })).toMatchObject({
    status: 'completed',
  });
});

it.each(['slot', 'window'] as const)(
  'retries refused admission only after the %s condition changes',
  async (condition) => {
    let now = 1001;
    const { service, reserveAgent, budget, analyze } = setup(':memory:', () => now);
    reserveAgent.reserve({
      id: 'occupied',
      repository: '/a',
      pipeline: 'p',
      policyRevision: 'rev',
      stage: 'analysis',
      attempt: 1,
      fingerprint: 'occupied',
      upperBound: 2,
      upperBoundTokens: 20,
      guaranteed: true,
    });
    if (condition === 'window') budget.finish('occupied', 'analysis', 1, now, 2, 20);
    const reserve = vi.spyOn(reserveAgent, 'reserve');
    expect(await service.run(input)).toMatchObject({ status: 'refused' });
    expect(await service.run(input)).toMatchObject({ status: 'refused' });
    expect(await service.run(input)).toMatchObject({ status: 'refused' });
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(analyze).not.toHaveBeenCalled();
    if (condition === 'slot') budget.finish('occupied', 'analysis', 1, now, 0, 0);
    else now += 86_400_001;
    expect(await service.run(input)).toMatchObject({ status: 'completed' });
    expect(await service.run(input)).toMatchObject({ status: 'completed' });
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(analyze).toHaveBeenCalledTimes(1);
  },
);

it('rechecks snapshot freshness after async admission and closes an unsent reservation at zero', async () => {
  const { service, budget, analyze } = setup();
  const current = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect(await service.run(input, undefined, current)).toMatchObject({
    status: 'refused',
    reason: { code: 'improvements.analysis_stale' },
  });
  expect(analyze).not.toHaveBeenCalled();
  expect(budget.get(input.id, 'analysis', 1)).toMatchObject({
    measured: 0,
    measuredTokens: 0,
    finishedAt: 1001,
  });
});

it('zero-settles a pause during pending admission and resumes the unsent intent exactly once', async () => {
  const { repository, reserveAgent, budget, analyzer, analyze } = setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reserve = vi.fn(async (request: Parameters<typeof reserveAgent.reserve>[0]) => {
    const reservation = reserveAgent.reserve(request);
    await gate;
    return reservation;
  });
  const service = new AnalysisService(repository, { reserve }, budget, analyzer, () => 1001);
  let paused = false;
  const guard = () => (paused ? ('paused' as const) : true);
  const pending = service.run(input, undefined, guard);
  await vi.waitFor(() => expect(reserve).toHaveBeenCalledTimes(1), { interval: 1 });
  paused = true;
  release();
  expect(await pending).toMatchObject({
    status: 'refused',
    reason: { code: 'improvements.analysis_paused' },
  });
  expect(budget.get(input.id, 'analysis', 1)).toMatchObject({
    measured: 0,
    measuredTokens: 0,
    finishedAt: 1001,
  });
  expect(budget.usage('analysis', 1001)).toMatchObject({
    active: 0,
    charged: 0,
    chargedTokens: 0,
    unknown: 0,
    unknownTokens: 0,
  });
  expect(analyze).not.toHaveBeenCalled();
  expect(await service.run(input, undefined, guard)).toMatchObject({ status: 'refused' });
  expect(reserve).toHaveBeenCalledTimes(1);
  paused = false;
  const resumed = new AnalysisService(repository, { reserve }, budget, analyzer, () => 1001);
  const results = await Promise.all([
    resumed.run(input, undefined, guard),
    resumed.run(input, undefined, guard),
  ]);
  expect(results).toMatchObject([{ status: 'completed' }, { status: 'completed' }]);
  expect(await service.run(input, undefined, guard)).toMatchObject({ status: 'completed' });
  expect(reserve).toHaveBeenCalledTimes(2);
  expect(analyze).toHaveBeenCalledTimes(1);
});

it('rejects a stale dispatch owner even when fingerprint and status still match', () => {
  const { repository } = setup();
  const old = {
    id: input.id,
    fingerprint: canonical(input),
    status: 'prepared' as const,
    owner: 'old',
  };
  const current = { ...old, owner: 'current' };
  expect(repository.claim(old)).toBe(true);
  expect(repository.compareAndSet(current, old)).toBe(true);
  expect(repository.compareAndSet({ ...old, status: 'refused' }, old)).toBe(false);
  expect(repository.get(input.id)).toEqual(current);
});

it.each([
  new Error('admission unavailable'),
  new AgentBudgetError('improvements.budget_slots', 'occupied', {
    scope: 'global',
    dimension: 'slots',
    limit: 1,
    used: 1,
    requested: 1,
  }),
])(
  'does not overwrite recovery with a late reservation refusal or its details (%s)',
  async (error) => {
    const { repository, reserveAgent, budget, analyzer, analyze } = setup();
    let reject!: (error: Error) => void;
    const reserve = vi.fn(
      () =>
        new Promise<never>((_resolve, fail) => {
          reject = fail;
        }),
    );
    const first = new AnalysisService(repository, { reserve }, budget, analyzer, () => 1001);
    const second = new AnalysisService(repository, reserveAgent, budget, analyzer, () => 1001);
    const pending = first.run(input);
    await vi.waitFor(() => expect(reserve).toHaveBeenCalledTimes(1), { interval: 1 });
    expect(second.recover()).toMatchObject([
      {
        status: 'unknown',
        reason: { code: 'improvements.analysis_recovery_unknown' },
      },
    ]);
    const recovered = repository.get(input.id);
    reject(error);
    expect(await pending).toEqual(recovered);
    expect(repository.get(input.id)).toEqual(recovered);
    expect(await first.run(input)).toEqual(recovered);
    expect(await second.run(input)).toEqual(recovered);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(analyze).not.toHaveBeenCalled();
  },
);
