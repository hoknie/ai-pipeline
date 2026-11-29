import { randomUUID } from 'node:crypto';
import { conflict, invalid, isAppError } from '../../../platform/errors/index.ts';
import type { AnalyzerPort } from '../ports/analysis.ts';
import type { AnalysisRepository } from '../repositories/analysis.ts';
import {
  ANALYSIS_MAX_INPUT_BYTES,
  ANALYSIS_MAX_OUTPUT_BYTES,
  type AnalysisInput,
  type AnalysisRecord,
  type AnalysisResult,
  type AnalyzerGuarantee,
  type AnalyzerResponse,
} from '../types/analysis.ts';
import { canonical } from '../types/canonical.ts';
import { AgentBudgetError } from '../types/budget-error.ts';
import type { PolicyBudgetRequest } from '../types/policy-budget.ts';
import type { AgentBudgetReservation } from '../types/agent-budget.ts';
import type { AgentBudgetService } from './agent-budget.ts';
import {
  analysisFailure,
  bounded,
  measuredUsage,
  resumable,
  sameRefusedInput,
  type AnalysisDispatchGuard,
} from './analysis-guards.ts';

export class AnalysisService {
  private readonly repository: AnalysisRepository;
  private readonly reserveAgent: {
    reserve(request: PolicyBudgetRequest): AgentBudgetReservation | Promise<AgentBudgetReservation>;
    condition?(input: AnalysisInput): string;
  };
  private readonly budget: Pick<AgentBudgetService, 'get' | 'finish' | 'usage'>;
  private readonly analyzer: AnalyzerPort;
  private readonly now: () => number;
  private readonly active = new Map<string, Promise<AnalysisResult>>();

  constructor(
    repository: AnalysisRepository,
    reserveAgent: {
      reserve(
        request: PolicyBudgetRequest,
      ): AgentBudgetReservation | Promise<AgentBudgetReservation>;
      condition?(input: AnalysisInput): string;
    },
    budget: Pick<AgentBudgetService, 'get' | 'finish' | 'usage'>,
    analyzer: AnalyzerPort,
    now: () => number,
  ) {
    this.repository = repository;
    this.reserveAgent = reserveAgent;
    this.budget = budget;
    this.analyzer = analyzer;
    this.now = now;
  }

  run(
    input: AnalysisInput,
    signal?: AbortSignal,
    beforeDispatch?: AnalysisDispatchGuard,
  ): Promise<AnalysisResult> {
    const fingerprint = canonical(input);
    if (Buffer.byteLength(fingerprint) > ANALYSIS_MAX_INPUT_BYTES)
      throw invalid('improvements.analysis_input', 'analysis input exceeds bounded facts limit');
    const old = this.repository.get(input.id);
    if (old && old.fingerprint !== fingerprint && !sameRefusedInput(old, input))
      throw conflict('improvements.analysis_conflict', 'conflicting analysis intent');
    const active = this.active.get(input.id);
    if (active) return active;
    const admissionKey = this.admissionKey(input);
    if (old && !resumable(old) && (old.status !== 'refused' || old.admissionKey === admissionKey))
      return Promise.resolve(this.recoverRecord(old));
    const record: AnalysisRecord & { owner: string } = {
      id: input.id,
      fingerprint,
      status: 'prepared',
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

  get(id: string): AnalysisResult | null {
    const record = this.repository.get(id);
    if (!record) return null;
    const { id: resultId, status, reason, response } = record;
    return {
      id: resultId,
      status,
      ...(reason ? { reason } : {}),
      ...(response === undefined ? {} : { response }),
    };
  }

  /** Startup recovery never sends: a crash can hide a successful external effect. */
  recover(): AnalysisResult[] {
    return this.repository
      .pending()
      .filter((record) => !this.active.has(record.id))
      .map((record) => this.recoverRecord(record));
  }

  private recoverRecord(record: AnalysisRecord): AnalysisRecord {
    this.finishExpired(record.id);
    if (record.status !== 'prepared' && record.status !== 'running') return record;
    const recovered: AnalysisRecord = {
      ...record,
      status: 'unknown',
      reason: { code: 'improvements.analysis_recovery_unknown' },
    };
    this.repository.compareAndSet(recovered, record);
    return this.repository.get(record.id)!;
  }

  private async execute(
    input: AnalysisInput,
    record: AnalysisRecord,
    signal?: AbortSignal,
    beforeDispatch?: AnalysisDispatchGuard,
  ): Promise<AnalysisResult> {
    const stopped = await this.checkDispatch(record, signal, beforeDispatch);
    if (stopped) return stopped;
    let guarantee: AnalyzerGuarantee | null;
    try {
      guarantee = this.analyzer.guarantee(input);
    } catch (error) {
      return this.save(
        record,
        'unavailable',
        isAppError(error) && error.code === 'improvements.analysis_input'
          ? error.code
          : 'improvements.analysis_model_unavailable',
      );
    }
    if (guarantee === null)
      return this.save(record, 'unavailable', 'improvements.analysis_model_unavailable');
    if (!bounded(guarantee))
      return this.save(record, 'unavailable', 'improvements.budget_unbounded');
    if (this.budget.get(input.id, 'analysis', 1)) {
      this.finishExpired(input.id);
      return this.save(record, 'unknown', 'improvements.analysis_recovery_unknown');
    }
    let timeoutMs: number;
    try {
      const reservation = await this.reserveAgent.reserve({
        id: input.id,
        repository: input.repository,
        pipeline: input.pipeline,
        policyRevision: input.policyRevision,
        stage: 'analysis',
        attempt: 1,
        fingerprint: canonical([record.fingerprint, guarantee]),
        upperBound: guarantee.upperBound,
        upperBoundTokens: guarantee.upperBoundTokens,
        guaranteed: guarantee.guaranteed,
      });
      if (reservation.finishedAt !== null) {
        return this.save(record, 'unknown', 'improvements.analysis_recovery_unknown');
      }
      timeoutMs = Math.min(
        reservation.admittedAt + reservation.timeoutMs - this.now(),
        guarantee.timeoutMs,
      );
    } catch (error) {
      return this.save(
        record,
        'refused',
        isAppError(error) && error.code ? error.code : 'improvements.analysis_budget_refused',
        error instanceof AgentBudgetError ? error.details : {},
      );
    }
    const cancelled = await this.checkDispatch(record, signal, beforeDispatch, true);
    if (cancelled) return cancelled;
    const running: AnalysisRecord = { ...record, status: 'running' };
    if (!this.repository.compareAndSet(running, record)) {
      // Recovery may have taken ownership while admission was awaiting availability.
      // No external call has started in this branch, so stopping is confirmed.
      this.finishUnsent(input.id);
      return this.repository.get(input.id)!;
    }
    const reservation = this.budget.get(input.id, 'analysis', 1)!;
    timeoutMs = Math.min(timeoutMs, reservation.admittedAt + reservation.timeoutMs - this.now());
    if (signal?.aborted || timeoutMs <= 0) {
      this.finishUnsent(input.id);
      return this.save(running, 'refused', 'improvements.analysis_aborted');
    }
    return this.send(input, running, { ...guarantee, timeoutMs }, signal);
  }

  private async send(
    input: AnalysisInput,
    record: AnalysisRecord,
    guarantee: AnalyzerGuarantee,
    signal?: AbortSignal,
  ): Promise<AnalysisResult> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      abort = () => {
        controller.abort();
      };
      signal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('analysis timeout'));
      }, guarantee.timeoutMs);
    });
    try {
      const result = await Promise.race([
        this.analyzer.analyze(
          { ...input, guarantee, maxOutputBytes: ANALYSIS_MAX_OUTPUT_BYTES },
          controller.signal,
        ),
        timeout,
      ]);
      this.finishMeasured(input.id, result, guarantee);
      if (signal?.aborted) return this.save(record, 'unknown', 'improvements.analysis_aborted');
      const json = JSON.stringify(result.response);
      if (json === undefined || Buffer.byteLength(json) > ANALYSIS_MAX_OUTPUT_BYTES)
        return this.save(record, 'failed', 'improvements.analysis_output_limit');
      const completed: AnalysisRecord = {
        ...record,
        status: 'completed',
        response: JSON.parse(json) as unknown,
      };
      this.repository.compareAndSet(completed, record);
      return this.repository.get(input.id)!;
    } catch (error) {
      const failure = analysisFailure(error, controller.signal.aborted, signal?.aborted ?? false);
      if (failure.unsent) this.finishUnsent(input.id);
      else this.finishUnknown(input.id);
      return this.save(record, failure.status, failure.code);
    } finally {
      clearTimeout(timer);
      if (abort) signal?.removeEventListener('abort', abort);
    }
  }

  private async checkDispatch(
    record: AnalysisRecord,
    signal?: AbortSignal,
    guard?: AnalysisDispatchGuard,
    reserved = false,
  ): Promise<AnalysisRecord | null> {
    const current = guard ? await guard() : true;
    if (!signal?.aborted && current === true) return null;
    if (reserved) this.finishUnsent(record.id);
    return this.save(
      record,
      'refused',
      signal?.aborted
        ? 'improvements.analysis_aborted'
        : current === 'paused'
          ? 'improvements.analysis_paused'
          : 'improvements.analysis_stale',
    );
  }

  private finishUnsent(id: string): void {
    const old = this.budget.get(id, 'analysis', 1);
    if (old && old.finishedAt === null)
      this.budget.finish(id, 'analysis', 1, Math.max(this.now(), old.admittedAt), 0, 0);
  }

  private finishUnknown(id: string): void {
    const old = this.budget.get(id, 'analysis', 1);
    if (old && old.finishedAt === null)
      this.budget.finish(id, 'analysis', 1, Math.max(this.now(), old.admittedAt), null, null);
  }

  private finishExpired(id: string): void {
    const old = this.budget.get(id, 'analysis', 1);
    // A recovered process may still be executing remotely. Unknown is not stopped.
    if (old && this.now() >= old.admittedAt + old.timeoutMs) this.finishUnknown(id);
  }

  private admissionKey(input: AnalysisInput): string {
    return canonical([
      input.policyRevision,
      input.selection ?? null,
      this.reserveAgent.condition?.(input) ?? null,
      this.budget.usage('analysis', this.now()),
      this.budget.usage('analysis', this.now(), input.repository),
    ]);
  }

  private finishMeasured(id: string, result: AnalyzerResponse, bound: AnalyzerGuarantee): void {
    const { cost, tokens } = measuredUsage(result, bound);
    const old = this.budget.get(id, 'analysis', 1)!;
    this.budget.finish(id, 'analysis', 1, Math.max(this.now(), old.admittedAt), cost, tokens);
  }

  private save(
    record: AnalysisRecord,
    status: AnalysisRecord['status'],
    code: string,
    details: Omit<NonNullable<AnalysisRecord['reason']>, 'code'> = {},
  ): AnalysisRecord {
    const result = { ...record, status, reason: { code, ...details } };
    this.repository.compareAndSet(result, record);
    return this.repository.get(record.id)!;
  }
}
