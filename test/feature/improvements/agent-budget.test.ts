import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { AgentBudgetRepository } from '../../../src/feature/improvements/repositories/agent-budget.ts';
import { AgentBudgetService } from '../../../src/feature/improvements/services/agent-budget.ts';
import type { AgentBudgetRequest } from '../../../src/feature/improvements/types/agent-budget.ts';
import { AgentBudgetError } from '../../../src/feature/improvements/types/budget-error.ts';

const request = (patch: Partial<AgentBudgetRequest> = {}): AgentBudgetRequest => ({
  id: 'a',
  stage: 'analysis',
  attempt: 1,
  repository: '/a',
  fingerprint: 'plan',
  now: 1000,
  timeoutMs: 100,
  upperBound: 5,
  upperBoundTokens: 50,
  guaranteed: true,
  limits: {
    global24h: 5,
    project24h: 5,
    global24hTokens: 50,
    project24hTokens: 50,
    globalSlots: 1,
    projectSlots: 1,
    maxAttempts: 2,
    maxTimeoutMs: 100,
    perAttempt: 5,
    perAttemptTokens: 50,
  },
  ...patch,
});

it('admits exact decimal cost boundaries but denies actual monetary excess', () => {
  const db = new Database(':memory:');
  try {
    const service = new AgentBudgetService(db, new AgentBudgetRepository(db));
    const limits = {
      ...request().limits,
      global24h: 0.3,
      project24h: 0.3,
      globalSlots: 4,
      projectSlots: 4,
      global24hTokens: 1000,
      project24hTokens: 1000,
    };
    service.reserve(request({ upperBound: 0.1, limits }));
    expect(service.reserve(request({ id: 'b', upperBound: 0.2, limits })).reserved).toBe(0.2);
    expect(() => service.reserve(request({ id: 'c', upperBound: 0.000000001, limits }))).toThrow(
      'agent budget',
    );
    expect(service.get('c', 'analysis', 1)).toBeNull();
  } finally {
    db.close();
  }
});

it('checks token and cost caps independently with typed quota reasons and no partial reservation', () => {
  const db = new Database(':memory:');
  try {
    const service = new AgentBudgetService(db, new AgentBudgetRepository(db));
    const cases = [
      {
        limits: { ...request().limits, global24hTokens: 49 },
        scope: 'global',
        dimension: 'tokens',
        limit: 49,
        requested: 50,
      },
      {
        limits: { ...request().limits, project24hTokens: 49 },
        scope: 'project',
        dimension: 'tokens',
        limit: 49,
        requested: 50,
      },
      {
        limits: { ...request().limits, perAttemptTokens: 49 },
        scope: 'attempt',
        dimension: 'tokens',
        limit: 49,
        requested: 50,
      },
      {
        limits: { ...request().limits, global24h: 4 },
        scope: 'global',
        dimension: 'cost',
        limit: 4,
        requested: 5,
      },
    ];
    for (const { limits, ...details } of cases) {
      let error: unknown;
      try {
        service.reserve(request({ limits }));
      } catch (failure) {
        error = failure;
      }
      expect(error).toBeInstanceOf(AgentBudgetError);
      expect((error as AgentBudgetError).details).toMatchObject({ ...details, used: 0 });
      expect(service.usage('analysis', 2000).charged).toBe(0);
    }
    expect(() => service.reserve(request({ upperBoundTokens: Infinity }))).toThrow();
    expect(() => service.reserve(request({ upperBoundTokens: 1.5 }))).toThrow();
  } finally {
    db.close();
  }
});

it('does not infer tokens from measured cost or cost from measured tokens, preserving unknown reserves', () => {
  const db = new Database(':memory:');
  try {
    const service = new AgentBudgetService(db, new AgentBudgetRepository(db));
    service.reserve(request());
    service.finish('a', 'analysis', 1, 2000, 0, null);
    expect(service.usage('analysis', 2000)).toMatchObject({
      charged: 0,
      chargedTokens: 50,
      unknown: 0,
      unknownTokens: 1,
    });
    expect(() => service.reserve(request({ id: 'b' }))).toThrow('token budget');
    service.reserve(request({ stage: 'generation' }));
    service.finish('a', 'generation', 1, 2000, null, 0);
    expect(service.usage('generation', 2000)).toMatchObject({
      charged: 5,
      chargedTokens: 0,
      unknown: 1,
      unknownTokens: 0,
    });
    expect(() => service.reserve(request({ id: 'b', stage: 'generation' }))).toThrow(
      'agent budget',
    );
    expect(() => service.reserve(request({ upperBoundTokens: 49 }))).toThrow('conflicting');
  } finally {
    db.close();
  }
});

it('atomically holds slots and separate stage budgets, retries idempotently and rejects conflicts', () => {
  const db = new Database(':memory:');
  try {
    const service = new AgentBudgetService(db, new AgentBudgetRepository(db));
    const admitted = service.reserve(request());
    expect(service.reserve(request({ now: 2000 }))).toEqual(admitted);
    expect(() => service.reserve(request({ fingerprint: 'other' }))).toThrow('conflicting');
    expect(() => service.reserve(request({ id: 'b', repository: '/b' }))).toThrow(
      'global agent slots',
    );
    service.reserve(request({ stage: 'generation' }));
    service.finish('a', 'analysis', 1, 2000, null);
    expect(service.usage('analysis', 2000)).toEqual({
      active: 0,
      charged: 5,
      unknown: 1,
      chargedTokens: 50,
      unknownTokens: 1,
      unboundedTokens: 0,
    });
    expect(() => service.reserve(request({ attempt: 2 }))).toThrow('global agent budget');
    service.finish('a', 'generation', 1, 2000, 0, 0);
    expect(service.usage('generation', 2000)).toEqual({
      active: 0,
      charged: 0,
      unknown: 0,
      chargedTokens: 0,
      unknownTokens: 0,
      unboundedTokens: 0,
    });
    expect(() => service.finish('a', 'generation', 1, 2000, 1)).toThrow('conflicting');
  } finally {
    db.close();
  }
});

it('rejects unbounded providers, infinite timeout, excess attempts and project ceilings', () => {
  const db = new Database(':memory:');
  try {
    const service = new AgentBudgetService(db, new AgentBudgetRepository(db));
    for (const patch of [{ guaranteed: false }, { timeoutMs: Infinity }, { attempt: 3 }]) {
      expect(() => service.reserve(request(patch))).toThrow();
    }
    expect(() =>
      service.reserve(request({ limits: { ...request().limits, project24h: 4 } })),
    ).toThrow('project agent budget');
    expect(service.usage('analysis', 2000).charged).toBe(0);
  } finally {
    db.close();
  }
});

it('retains unknown usage and unfinished slots across restart and beyond the window', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'aip-budget-')), 'state.db');
  const first = new Database(path);
  new AgentBudgetService(first, new AgentBudgetRepository(first)).reserve(request());
  first.close();
  const second = new Database(path);
  try {
    const service = new AgentBudgetService(second, new AgentBudgetRepository(second));
    expect(service.usage('analysis', 100_000_000)).toEqual({
      active: 1,
      charged: 5,
      unknown: 1,
      chargedTokens: 50,
      unknownTokens: 1,
      unboundedTokens: 0,
    });
    expect(service.reservations('/a', 'a')).toEqual([
      expect.objectContaining({
        id: 'a',
        repository: '/a',
        reserved: 5,
        reservedTokens: 50,
        measured: null,
        measuredTokens: null,
        finishedAt: null,
      }),
    ]);
    expect(service.reservations('/other', 'a')).toEqual([]);
    expect(service.reservations('/a', 'other')).toEqual([]);
    expect(() => service.reserve(request({ id: 'b', now: 100_000_000 }))).toThrow('slots');
  } finally {
    second.close();
  }
});

it('reads persisted measurements and unknowns scoped by both project and improvement id', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'aip-budget-read-')), 'state.db');
  const first = new Database(path);
  const service = new AgentBudgetService(first, new AgentBudgetRepository(first));
  service.reserve(request());
  service.finish('a', 'analysis', 1, 2000, 0, 7);
  service.reserve(request({ stage: 'generation' }));
  first.close();
  const second = new Database(path);
  try {
    const reopened = new AgentBudgetService(second, new AgentBudgetRepository(second));
    expect(reopened.reservations('/a', 'a')).toEqual([
      expect.objectContaining({
        stage: 'analysis',
        reserved: 5,
        reservedTokens: 50,
        measured: 0,
        measuredTokens: 7,
        finishedAt: 2000,
      }),
      expect.objectContaining({
        stage: 'generation',
        reserved: 5,
        reservedTokens: 50,
        measured: null,
        measuredTokens: null,
        finishedAt: null,
      }),
    ]);
    expect(reopened.reservations('/other', 'a')).toEqual([]);
    expect(reopened.reservations('/a', 'other')).toEqual([]);
  } finally {
    second.close();
  }
});
