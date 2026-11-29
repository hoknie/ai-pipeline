import { randomUUID } from 'node:crypto';
import { conflict, invalid, isAppError } from '../../../../platform/errors/index.ts';
import type { GeneratorPort } from '../../ports/generation.ts';
import type { GenerationCallRepository } from '../../repositories/generation-call.ts';
import type { AnalyzerGuarantee } from '../../types/analysis.ts';
import {
  GENERATION_MAX_OUTPUT_BYTES,
  type GenerationCallInput,
  type GenerationCallRecord,
  type GenerationDispatchGuard,
} from '../../types/generation-call.ts';
import { canonical } from '../../types/canonical.ts';
import { AgentBudgetError } from '../../types/budget-error.ts';
import type { PolicyBudgetRequest } from '../../types/policy-budget.ts';
import type { AgentBudgetReservation } from '../../types/agent-budget.ts';
import type { AgentBudgetService } from '../agent-budget.ts';
import { bounded, measuredUsage } from '../analysis-guards.ts';
import { failure, generationFingerprint, resumable, sameRefusedInput } from './call-guards.ts';

export class GenerationCallService {
  private readonly active = new Map<string, Promise<GenerationCallRecord>>();
  private readonly repository: GenerationCallRepository;
  private readonly reserveAgent: {
    reserve(request: PolicyBudgetRequest): AgentBudgetReservation | Promise<AgentBudgetReservation>;
    condition?(input: GenerationCallInput): string;
  };
  private readonly budget: Pick<AgentBudgetService, 'get' | 'finish' | 'usage'>;
  private readonly generator: GeneratorPort;
  private readonly now: () => number;

  constructor(
    repository: GenerationCallRepository,
    reserveAgent: GenerationCallService['reserveAgent'],
    budget: Pick<AgentBudgetService, 'get' | 'finish' | 'usage'>,
    generator: GeneratorPort,
    now: () => number,
  ) {
    this.repository = repository;
    this.reserveAgent = reserveAgent;
    this.budget = budget;
    this.generator = generator;
    this.now = now;
  }

  run(
    input: GenerationCallInput,
    signal?: AbortSignal,
    beforeDispatch?: GenerationDispatchGuard,
  ): Promise<GenerationCallRecord> {
    const fingerprint = generationFingerprint(input);
    for (const limit of [input.maxInputBytes, input.maxOutputBytes])
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit <= 0))
        throw invalid('improvements.generation_input', 'Invalid generation byte limit');
    // The adapter bounds its actual serialized payload; the frozen baseline is
    // local-only and must neither consume that allowance nor enter the journal.
    for (const pending of this.repository.pending())
      if (pending.status === 'unknown') this.recoverRecord(pending);
    const old = this.repository.get(input.id);
    if (old && old.fingerprint !== fingerprint && !sameRefusedInput(old, input))
      throw conflict('improvements.generation_conflict', 'Conflicting generation intent');
    const active = this.active.get(input.id);
    if (active) return active;
    // Another handler may own this live dispatch. Only explicit startup recovery
    // may turn an interrupted call into unknown; an ordinary repeat cannot steal it.
    if (old?.status === 'prepared' || old?.status === 'running') return Promise.resolve(old);
    const admissionKey = canonical([
      input.policyRevision,
      input.selection ?? null,
      this.reserveAgent.condition?.(input) ?? null,
      this.budget.usage('generation', this.now()),
      this.budget.usage('generation', this.now(), input.repository),
    ]);
    if (
      old &&
      old.status !== 'unavailable' &&
      !resumable(old) &&
      (old.status !== 'refused' || old.admissionKey === admissionKey)
    )
      return Promise.resolve(this.recoverRecord(old));
    const record = {
      id: input.id,
      fingerprint,
      status: 'prepared' as const,
      admissionKey,
      owner: randomUUID(),
    };
    const claimed = old
      ? this.repository.retry(record, old, resumable(old))
      : this.repository.claim(record);
    if (!claimed) return this.run(input, signal, beforeDispatch);
    const work = this.execute(input, record, signal, beforeDispatch).finally(() =>
      this.active.delete(input.id),
    );
    this.active.set(input.id, work);
    return work;
  }

  get(id: string): GenerationCallRecord | null {
    return this.repository.get(id);
  }

  model(id: string): string | null {
    return this.repository.get(id)?.model ?? null;
  }

  /** Recovery never sends: acknowledgement may have been lost after payment. */
  recover(): GenerationCallRecord[] {
    return this.repository
      .pending()
      .filter((record) => !this.active.has(record.id))
      .map((record) => this.recoverRecord(record));
  }

  private recoverRecord(record: GenerationCallRecord): GenerationCallRecord {
    const old = this.budget.get(record.id, 'generation', 1);
    if (old && this.now() >= old.admittedAt + old.timeoutMs) this.finish(record.id, null, null);
    if (record.status !== 'prepared' && record.status !== 'running') return record;
    return this.save(record, 'unknown', 'improvements.generation_recovery_unknown');
  }

  private async execute(
    input: GenerationCallInput,
    record: GenerationCallRecord,
    signal?: AbortSignal,
    guard?: GenerationDispatchGuard,
  ): Promise<GenerationCallRecord> {
    const stopped = await this.checkDispatch(record, signal, guard);
    if (stopped) return stopped;
    let guarantee: AnalyzerGuarantee | null;
    try {
      guarantee = this.generator.guarantee(input);
    } catch (error) {
      return this.save(
        record,
        'unavailable',
        isAppError(error) && error.code === 'improvements.generation_input'
          ? error.code
          : 'improvements.generation_model_unavailable',
      );
    }
    if (guarantee === null)
      return this.save(record, 'unavailable', 'improvements.generation_model_unavailable');
    if (!bounded(guarantee))
      return this.save(record, 'unavailable', 'improvements.budget_unbounded');
    const identified = { ...record, model: guarantee.model };
    if (!this.repository.compareAndSet(identified, record)) return this.repository.get(input.id)!;
    record = identified;
    if (this.budget.get(input.id, 'generation', 1)) return this.recoverRecord(record);
    let timeoutMs: number;
    try {
      const reservation = await this.reserveAgent.reserve({
        id: input.id,
        repository: input.repository,
        pipeline: input.pipeline,
        policyRevision: input.policyRevision,
        stage: 'generation',
        attempt: 1,
        fingerprint: canonical([record.fingerprint, guarantee]),
        upperBound: guarantee.upperBound,
        upperBoundTokens: guarantee.upperBoundTokens,
        guaranteed: guarantee.guaranteed,
      });
      if (reservation.finishedAt !== null)
        return this.save(record, 'unknown', 'improvements.generation_recovery_unknown');
      timeoutMs = Math.min(
        reservation.admittedAt + reservation.timeoutMs - this.now(),
        guarantee.timeoutMs,
      );
    } catch (error) {
      return this.save(
        record,
        'refused',
        isAppError(error) && error.code ? error.code : 'improvements.generation_budget_refused',
        error instanceof AgentBudgetError ? error.details : {},
      );
    }
    const cancelled = await this.checkDispatch(record, signal, guard, true);
    if (cancelled) return cancelled;
    const running: GenerationCallRecord = { ...record, status: 'running' };
    if (!this.repository.compareAndSet(running, record)) {
      this.finish(input.id, 0, 0);
      return this.repository.get(input.id)!;
    }
    const reservation = this.budget.get(input.id, 'generation', 1)!;
    timeoutMs = Math.min(timeoutMs, reservation.admittedAt + reservation.timeoutMs - this.now());
    if (signal?.aborted || timeoutMs <= 0) {
      this.finish(input.id, 0, 0);
      return this.save(running, 'refused', 'improvements.generation_aborted');
    }
    return this.send(input, running, { ...guarantee, timeoutMs }, signal);
  }

  private async send(
    input: GenerationCallInput,
    record: GenerationCallRecord,
    guarantee: AnalyzerGuarantee,
    signal?: AbortSignal,
  ): Promise<GenerationCallRecord> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => controller.abort();
    const timeout = new Promise<never>((_resolve, reject) => {
      signal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('generation timeout'));
      }, guarantee.timeoutMs);
    });
    try {
      const maxOutputBytes = Math.min(
        input.maxOutputBytes ?? GENERATION_MAX_OUTPUT_BYTES,
        GENERATION_MAX_OUTPUT_BYTES,
      );
      const result = await Promise.race([
        this.generator.generate({ ...input, guarantee, maxOutputBytes }, controller.signal),
        timeout,
      ]);
      const { cost, tokens } = measuredUsage(result, guarantee);
      this.finish(input.id, cost, tokens);
      if (signal?.aborted) return this.save(record, 'unknown', 'improvements.generation_aborted');
      const json = JSON.stringify(result.response);
      if (json === undefined || Buffer.byteLength(json) > maxOutputBytes)
        return this.save(record, 'failed', 'improvements.generation_output_limit');
      this.repository.compareAndSet(
        { ...record, status: 'completed', response: JSON.parse(json) as unknown },
        record,
      );
      return this.repository.get(input.id)!;
    } catch (error) {
      const result = failure(error, controller.signal.aborted, signal?.aborted ?? false);
      const usage = result.usage
        ? measuredUsage({ response: null, ...result.usage }, guarantee)
        : null;
      this.finish(
        input.id,
        result.unsent ? 0 : (usage?.cost ?? null),
        result.unsent ? 0 : (usage?.tokens ?? null),
      );
      return this.save(record, result.status, result.code);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }

  private async checkDispatch(
    record: GenerationCallRecord,
    signal?: AbortSignal,
    guard?: GenerationDispatchGuard,
    reserved = false,
  ): Promise<GenerationCallRecord | null> {
    let current;
    try {
      current = guard ? await guard() : true;
    } catch {
      if (reserved) this.finish(record.id, 0, 0);
      return this.save(record, 'refused', 'improvements.generation_guard_failed');
    }
    if (!signal?.aborted && current === true) return null;
    if (reserved) this.finish(record.id, 0, 0);
    return this.save(
      record,
      'refused',
      signal?.aborted
        ? 'improvements.generation_aborted'
        : current === 'paused'
          ? 'improvements.generation_paused'
          : 'improvements.generation_stale',
    );
  }

  private finish(id: string, cost: number | null, tokens: number | null): void {
    const old = this.budget.get(id, 'generation', 1);
    if (old && old.finishedAt === null)
      this.budget.finish(id, 'generation', 1, Math.max(this.now(), old.admittedAt), cost, tokens);
  }

  private save(
    record: GenerationCallRecord,
    status: GenerationCallRecord['status'],
    code: string,
    details: Omit<NonNullable<GenerationCallRecord['reason']>, 'code'> = {},
  ): GenerationCallRecord {
    this.repository.compareAndSet({ ...record, status, reason: { code, ...details } }, record);
    return this.repository.get(record.id)!;
  }
}
