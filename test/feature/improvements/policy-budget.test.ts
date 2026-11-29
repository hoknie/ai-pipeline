import { expect, it, vi } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import type {
  ImprovementBudget,
  ImprovementPolicy,
} from '../../../src/feature/swarm-config/types/index.ts';
import type { PolicyBudgetRequest } from '../../../src/feature/improvements/types/policy-budget.ts';
import { AgentBudgetRepository } from '../../../src/feature/improvements/repositories/agent-budget.ts';
import { AgentBudgetService } from '../../../src/feature/improvements/services/agent-budget.ts';
import { PolicyBudgetService } from '../../../src/feature/improvements/services/policy-budget.ts';

const globalBudget: ImprovementBudget = {
  cost: 10,
  tokens: 100,
  per_attempt_cost: 5,
  per_attempt_tokens: 50,
  attempts: 2,
  timeout: 100,
  concurrency: 4,
};
const projectBudget: ImprovementBudget = {
  ...globalBudget,
  cost: 4,
  tokens: 40,
  timeout: 80,
  concurrency: 1,
};

function policy(): ImprovementPolicy {
  return {
    mode: 'automatic_probes',
    scope: { level: 'project', repository: '/a', pipeline: 'p' },
    revision: 'revision-1',
    limits: {
      analysis: projectBudget,
      generation: projectBudget,
      probes: { per_root: 12, per_experiment: 12, per_window: 24, concurrency: 1 },
    },
    history_window: 1000,
    min_roots: 2,
    analysis_period: 100,
    cooldown: 100,
    agent: 'claude',
    provider: null,
    model: 'model',
    projects: ['/a'],
    pipelines: ['p'],
    changes: ['additional_prompt'],
    origins: {},
    unavailableReason: null,
  };
}
const request = (patch: Partial<PolicyBudgetRequest> = {}): PolicyBudgetRequest => ({
  id: 'intent',
  repository: '/a',
  pipeline: 'p',
  policyRevision: 'revision-1',
  stage: 'analysis',
  attempt: 1,
  fingerprint: 'plan',
  upperBound: 3,
  upperBoundTokens: 30,
  guaranteed: true,
  ...patch,
});

function setup() {
  const db = new Database(':memory:');
  const raw = new AgentBudgetService(db, new AgentBudgetRepository(db));
  const state = { policy: policy(), global: { analysis: globalBudget, generation: globalBudget } };
  const resolve = vi.fn(() => state);
  const service = new PolicyBudgetService(raw, { resolve }, () => 1234);
  return { db, raw, state, resolve, service };
}

it('derives independent global/project money, token, attempt and timeout ceilings on the server', () => {
  const { db, raw, service } = setup();
  try {
    const reserve = vi.spyOn(raw, 'reserve');
    expect(service.reserve(request()).timeoutMs).toBe(80_000);
    expect(reserve).toHaveBeenCalledWith(
      expect.objectContaining({
        now: 1234,
        timeoutMs: 80_000,
        limits: {
          global24h: 10,
          project24h: 4,
          global24hTokens: 100,
          project24hTokens: 40,
          globalSlots: 4,
          projectSlots: 1,
          maxAttempts: 2,
          maxTimeoutMs: 80_000,
          perAttempt: 5,
          perAttemptTokens: 50,
        },
      }),
    );
  } finally {
    db.close();
  }
});

it('rechecks drift before each new reservation while allowing exact replay without another charge', () => {
  const { db, raw, state, resolve, service } = setup();
  try {
    const admitted = service.reserve(request());
    state.policy = { ...state.policy, mode: 'off', revision: 'revision-2' };
    expect(service.reserve(request())).toEqual(admitted);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(() => service.reserve(request({ attempt: 2 }))).toThrow('policy changed');
    expect(() => service.reserve(request({ attempt: 2, policyRevision: 'revision-2' }))).toThrow(
      'does not permit',
    );
    expect(() => service.reserve(request({ pipeline: 'another' }))).toThrow('conflicting');
    expect(() => service.reserve(request({ policyRevision: 'revision-2' }))).toThrow('conflicting');
    expect(raw.usage('analysis', 1234)).toMatchObject({ charged: 3, chargedTokens: 30, active: 1 });
  } finally {
    db.close();
  }
});

it('converts policy seconds to milliseconds and refuses overflowing durations before reserving', () => {
  const { db, raw, state, service } = setup();
  try {
    state.policy.limits.analysis = { ...projectBudget, timeout: 300 };
    state.global.analysis = { ...globalBudget, timeout: 600 };
    expect(service.reserve(request()).timeoutMs).toBe(300_000);
    state.policy.limits.analysis = { ...projectBudget, timeout: Number.MAX_VALUE };
    state.global.analysis = { ...globalBudget, timeout: Number.MAX_VALUE };
    expect(() => service.reserve(request({ id: 'overflow' }))).toThrow(
      'finite positive milliseconds',
    );
    expect(raw.reservations('/a', 'overflow')).toEqual([]);
  } finally {
    db.close();
  }
});

it('blocks generation in proposals, unavailable policies and policies for another scope', () => {
  const { db, state, service } = setup();
  try {
    state.policy.mode = 'proposals';
    expect(() => service.reserve(request({ stage: 'generation' }))).toThrow('does not permit');
    state.policy.unavailableReason = { code: 'model.unavailable', message: 'model unavailable' };
    expect(() => service.reserve(request())).toThrow('model unavailable');
    state.policy.unavailableReason = null;
    state.policy.scope = { level: 'project', repository: '/other', pipeline: 'p' };
    expect(() => service.reserve(request())).toThrow('another project');
    state.policy.scope = policy().scope;
    expect(service.reserve(request()).stage).toBe('analysis');
  } finally {
    db.close();
  }
});

it('rejects caller-supplied expanded limits and enforces project caps even when global caps fit', () => {
  const { db, raw, service } = setup();
  try {
    const expanded = { ...request(), limits: { global24h: 1_000_000, project24h: 1_000_000 } };
    expect(() => service.reserve(expanded)).toThrow('server-owned');
    const expandedTimeout = { ...request(), timeoutMs: 1_000_000 };
    expect(() => service.reserve(expandedTimeout)).toThrow('server-owned');
    expect(() => service.reserve(request({ upperBound: 5 }))).toThrow('project agent budget');
    expect(() => service.reserve(request({ upperBoundTokens: 50 }))).toThrow(
      'project agent token budget',
    );
    expect(raw.usage('analysis', 1234)).toMatchObject({ charged: 0, chargedTokens: 0, active: 0 });
  } finally {
    db.close();
  }
});

it('requires a concrete pipeline before policy resolution or durable reservation', () => {
  const { db, raw, resolve, service } = setup();
  try {
    for (const pipeline of [undefined, '', '   ']) {
      expect(() => service.reserve({ ...request(), pipeline } as PolicyBudgetRequest)).toThrow(
        'concrete pipeline',
      );
      expect(raw.reservations('/a', 'intent')).toEqual([]);
    }
    expect(resolve).not.toHaveBeenCalled();
  } finally {
    db.close();
  }
});

it('preserves the specific unavailable reason even when effective policy is off', () => {
  const { db, state, service } = setup();
  try {
    state.policy.mode = 'off';
    state.policy.unavailableReason = {
      code: 'model_unavailable',
      message: 'catalog model unavailable',
    };
    expect(() => service.reserve(request())).toThrow('catalog model unavailable');
  } finally {
    db.close();
  }
});
