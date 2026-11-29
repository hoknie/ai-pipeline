import { conflict, invalid } from '../../../platform/errors/index.ts';
import type { PolicyBudgetPort } from '../ports/policy-budget.ts';
import type { PolicyBudgetRequest } from '../types/policy-budget.ts';
import type { AgentBudgetRequest, AgentBudgetReservation } from '../types/agent-budget.ts';
import type { AgentBudgetService } from './agent-budget.ts';

/** The production boundary: raw budget admission remains an internal storage primitive. */
export class PolicyBudgetService {
  private readonly rawBudget: Pick<AgentBudgetService, 'get' | 'reserve'>;
  private readonly policyPort: PolicyBudgetPort;
  private readonly now: () => number;

  constructor(
    rawBudget: Pick<AgentBudgetService, 'get' | 'reserve'>,
    policyPort: PolicyBudgetPort,
    now: () => number,
  ) {
    this.rawBudget = rawBudget;
    this.policyPort = policyPort;
    this.now = now;
  }

  reserve(request: PolicyBudgetRequest): AgentBudgetReservation {
    if (typeof request.pipeline !== 'string' || request.pipeline.trim().length === 0)
      throw invalid('improvements.policy_scope', 'A concrete pipeline is required');
    if ('limits' in request || 'timeoutMs' in request || 'now' in request) {
      throw invalid(
        'improvements.policy_budget_input',
        'budget limits, timeout and time are server-owned',
      );
    }
    // Bind the durable intent to its full scope/revision and bounds, not just a caller digest.
    const fingerprint = JSON.stringify([
      'policy-budget/v1',
      request.repository,
      request.pipeline,
      request.policyRevision,
      request.stage,
      request.attempt,
      request.fingerprint,
      request.upperBound,
      request.upperBoundTokens,
      request.guaranteed,
    ]);
    const old = this.rawBudget.get(request.id, request.stage, request.attempt);
    if (old) {
      if (
        old.fingerprint !== fingerprint ||
        old.repository !== request.repository ||
        old.reserved !== request.upperBound ||
        old.reservedTokens !== request.upperBoundTokens
      ) {
        throw conflict('improvements.budget_conflict', 'conflicting policy budget intent');
      }
      return old;
    }
    const { timeoutMs, limits } = this.configuration(request);
    // No await between resolving policy and BEGIN IMMEDIATE in the raw service.
    return this.rawBudget.reserve({
      id: request.id,
      repository: request.repository,
      stage: request.stage,
      attempt: request.attempt,
      fingerprint,
      upperBound: request.upperBound,
      upperBoundTokens: request.upperBoundTokens,
      guaranteed: request.guaranteed,
      now: this.now(),
      timeoutMs,
      limits,
    });
  }

  private configuration(
    request: PolicyBudgetRequest,
  ): Pick<AgentBudgetRequest, 'timeoutMs' | 'limits'> {
    const { policy, global } = this.policyPort.resolve({
      level: 'project',
      repository: request.repository,
      pipeline: request.pipeline,
    });
    if (
      policy.scope.level !== 'project' ||
      policy.scope.repository !== request.repository ||
      policy.scope.pipeline !== request.pipeline
    ) {
      throw invalid(
        'improvements.policy_scope',
        'budget policy belongs to another project or pipeline',
      );
    }
    if (policy.revision !== request.policyRevision) {
      throw conflict(
        'improvements.policy_revision',
        'improvement policy changed before budget admission',
      );
    }
    if (policy.unavailableReason) {
      throw invalid(
        policy.unavailableReason.code,
        policy.unavailableReason.message ?? 'improvement policy unavailable',
      );
    }
    if (
      policy.mode === 'off' ||
      (request.stage === 'generation' && policy.mode !== 'automatic_probes')
    ) {
      throw invalid(
        'improvements.policy_mode',
        'improvement policy does not permit this agent stage',
      );
    }
    const project = policy.limits[request.stage];
    const ceiling = global[request.stage];
    const timeoutMs = Math.min(project.timeout, ceiling.timeout) * 1000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw invalid(
        'improvements.budget_invalid',
        'policy timeout must convert to finite positive milliseconds',
      );
    }
    const limits: AgentBudgetRequest['limits'] = {
      global24h: ceiling.cost,
      global24hTokens: ceiling.tokens,
      project24h: Math.min(project.cost, ceiling.cost),
      project24hTokens: Math.min(project.tokens, ceiling.tokens),
      globalSlots: ceiling.concurrency,
      projectSlots: Math.min(project.concurrency, ceiling.concurrency),
      maxAttempts: Math.min(project.attempts, ceiling.attempts),
      maxTimeoutMs: timeoutMs,
      perAttempt: Math.min(project.per_attempt_cost, ceiling.per_attempt_cost),
      perAttemptTokens: Math.min(project.per_attempt_tokens, ceiling.per_attempt_tokens),
    };
    return { timeoutMs, limits };
  }
}
