import { conflict, invalid, notFound } from '../../../platform/errors/index.ts';
import type { Database } from '../../../platform/sqlite/index.ts';
import { AgentBudgetError } from '../types/budget-error.ts';
import type { AgentBudgetRepository } from '../repositories/agent-budget.ts';
import type {
  AgentBudgetRequest,
  AgentBudgetReservation,
  BudgetStage,
} from '../types/agent-budget.ts';

// SQLite REAL and JS numbers may round an exact decimal boundary upwards.
// Ignore only floating-point representation noise, not a monetary increment.
function exceedsCost(used: number, requested: number, limit: number): boolean {
  const total = used + requested;
  return total > limit && total - limit > Number.EPSILON * Math.max(total, limit) * 4;
}

export class AgentBudgetService {
  private readonly database: Database;
  private readonly repository: AgentBudgetRepository;
  private readonly publish?: import('../ports/index.ts').ImprovementsPublishPort;
  constructor(
    database: Database,
    repository: AgentBudgetRepository,
    publish?: import('../ports/index.ts').ImprovementsPublishPort,
  ) {
    this.database = database;
    this.repository = repository;
    this.publish = publish;
  }

  reserve(request: AgentBudgetRequest): AgentBudgetReservation {
    const result = this.database.transaction(() => {
      const old = this.repository.get(request.id, request.stage, request.attempt);
      if (old) {
        if (
          old.fingerprint !== request.fingerprint ||
          old.repository !== request.repository ||
          old.timeoutMs !== request.timeoutMs ||
          old.reserved !== request.upperBound ||
          old.reservedTokens !== request.upperBoundTokens
        ) {
          throw conflict('improvements.budget_conflict', 'conflicting agent budget reservation');
        }
        return old;
      }
      this.validate(request);
      this.check(request);
      this.repository.writeReserve(request);
      return this.repository.get(request.id, request.stage, request.attempt)!;
    });
    this.publish?.changed();
    return result;
  }

  finish(
    id: string,
    stage: BudgetStage,
    attempt: number,
    now: number,
    measured: number | null,
    measuredTokens: number | null = null,
  ): AgentBudgetReservation {
    const result = this.database.transaction(() => {
      const old = this.repository.get(id, stage, attempt);
      if (!old) throw notFound('improvements.budget_missing', 'agent budget reservation not found');
      if (
        !Number.isFinite(now) ||
        now < old.admittedAt ||
        (measured !== null &&
          (!Number.isFinite(measured) || measured < 0 || measured > old.reserved)) ||
        (measuredTokens !== null &&
          (!Number.isSafeInteger(measuredTokens) ||
            measuredTokens < 0 ||
            (old.reservedTokens !== null && measuredTokens > old.reservedTokens)))
      ) {
        throw invalid('improvements.budget_usage', 'invalid measured agent usage');
      }
      if (old.finishedAt !== null) {
        if (old.measured !== measured || old.measuredTokens !== measuredTokens)
          throw conflict('improvements.budget_conflict', 'conflicting agent usage');
        return old;
      }
      this.repository.writeFinish(id, stage, attempt, now, measured, measuredTokens);
      return this.repository.get(id, stage, attempt)!;
    });
    this.publish?.changed();
    return result;
  }

  usage(stage: BudgetStage, now: number, repository: string | null = null) {
    return this.repository.usage(stage, now, repository);
  }

  quotaUsage(stage: BudgetStage, now: number, repository: string | null = null) {
    return {
      ...this.repository.usage(stage, now, repository),
      ...this.repository.quotaUsage(stage, now, repository),
    };
  }

  get(id: string, stage: BudgetStage, attempt: number): AgentBudgetReservation | null {
    return this.repository.get(id, stage, attempt);
  }

  reservations(repository: string, id: string): AgentBudgetReservation[] {
    return this.repository.reservations(repository, id);
  }

  private validate(request: AgentBudgetRequest): void {
    const { limits } = request;
    if (!request.guaranteed)
      throw invalid('improvements.budget_unbounded', 'provider cannot guarantee an upper bound');
    if (
      !Number.isFinite(request.now) ||
      !Number.isFinite(request.upperBound) ||
      request.upperBound <= 0 ||
      !Number.isSafeInteger(request.upperBoundTokens) ||
      request.upperBoundTokens <= 0 ||
      !Number.isSafeInteger(request.attempt) ||
      request.attempt < 1 ||
      !Number.isFinite(request.timeoutMs) ||
      request.timeoutMs <= 0
    ) {
      throw invalid(
        'improvements.budget_invalid',
        'finite budget, timeout and positive attempt required',
      );
    }
    for (const value of Object.values(limits)) {
      if (!Number.isFinite(value) || value < 0)
        throw invalid('improvements.budget_invalid', 'finite nonnegative ceiling required');
    }
    for (const value of [
      limits.globalSlots,
      limits.projectSlots,
      limits.maxAttempts,
      limits.global24hTokens,
      limits.project24hTokens,
      limits.perAttemptTokens,
    ]) {
      if (!Number.isSafeInteger(value))
        throw invalid('improvements.budget_invalid', 'integer concurrency and attempts required');
    }
    const checks = [
      ['cost', limits.perAttempt, 0, request.upperBound],
      ['tokens', limits.perAttemptTokens, 0, request.upperBoundTokens],
      ['timeout', limits.maxTimeoutMs, 0, request.timeoutMs],
      ['attempts', limits.maxAttempts, 0, request.attempt],
      ['attempts', limits.maxAttempts, this.repository.attempts(request.id, request.stage), 1],
    ] as const;
    for (const [dimension, limit, used, requested] of checks) {
      if (dimension === 'cost' ? exceedsCost(used, requested, limit) : used + requested > limit)
        throw new AgentBudgetError(
          'improvements.budget_attempt',
          'agent attempt ceiling exceeded',
          { scope: 'attempt', dimension, limit, used, requested },
        );
    }
  }

  private check(request: AgentBudgetRequest): void {
    const { limits } = request;
    const scopes = [
      [
        'global',
        this.repository.usage(request.stage, request.now),
        limits.global24h,
        limits.globalSlots,
        limits.global24hTokens,
      ],
      [
        'project',
        this.repository.usage(request.stage, request.now, request.repository),
        limits.project24h,
        limits.projectSlots,
        limits.project24hTokens,
      ],
    ] as const;
    for (const [scope, usage, ceiling, slots, tokens] of scopes) {
      if (usage.active >= slots)
        throw new AgentBudgetError(
          'improvements.budget_slots',
          `${scope} agent slots: limit ${slots}, used ${usage.active}, requested 1`,
          { scope, dimension: 'slots', limit: slots, used: usage.active, requested: 1 },
        );
      if (exceedsCost(usage.charged, request.upperBound, ceiling)) {
        const code = usage.unknown
          ? 'improvements.budget_unknown'
          : 'improvements.budget_exhausted';
        throw new AgentBudgetError(
          code,
          `${scope} agent budget: limit ${ceiling}, used ${usage.charged}, requested ${request.upperBound}`,
          {
            scope,
            dimension: 'cost',
            limit: ceiling,
            used: usage.charged,
            requested: request.upperBound,
            unknown: usage.unknown > 0,
          },
        );
      }
      if (usage.unboundedTokens || usage.chargedTokens + request.upperBoundTokens > tokens) {
        throw new AgentBudgetError(
          usage.unknownTokens ? 'improvements.budget_unknown' : 'improvements.budget_exhausted',
          `${scope} agent token budget: limit ${tokens}, used ${usage.chargedTokens}, requested ${request.upperBoundTokens}`,
          {
            scope,
            dimension: 'tokens',
            limit: tokens,
            used: usage.chargedTokens,
            requested: request.upperBoundTokens,
            unknown: usage.unknownTokens > 0,
          },
        );
      }
    }
  }
}
