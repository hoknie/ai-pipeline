import { randomUUID } from 'node:crypto';
import { checkObservation } from '../effects/observations/check.ts';
import { executeVerification } from '../effects/verification-execution/execute.ts';
import { recoverManagedChecks } from '../effects/verification-execution/recover.ts';
import { type RunState, type UnitScope } from '../../types/index.ts';
import type { VerificationReceiptV1 } from '../../types/verification/receipt.ts';
import { rejected } from '../../../../platform/errors/index.ts';
import type {
  VerificationExecutionPort,
  VerificationExecutionAdmission,
  VerificationExecutionLease,
} from '../../ports/verification/execution.ts';
import type { WorkerCheckRequest, WorkerCheckResult } from '../../types/verification/worker.ts';
import type { RunChecksDependencies } from './observations/context.ts';
export type { RunChecksDependencies } from './observations/context.ts';
import { beginVerification } from './begin.ts';
import { authorizeCheck } from './authorization.ts';
import { activeCheckWorker } from './worker-context.ts';
import { readCheckOutput, readCheckStatus, type CheckReadDependencies } from './check-reads.ts';
import {
  finalCheckContext,
  runUnitFinal,
  resolveCheckContext,
  type VerificationCheckJob,
  checkStillAuthorized,
  checksAreActive,
} from './unit-plan/final.ts';

/** Worker-facing managed path. No daemon observation or log-writing authority escapes it. */
export class RunChecksService {
  private readonly trustedFinal = new Map<string, ReturnType<typeof activeCheckWorker>>();
  private readonly dependencies: RunChecksDependencies;
  private readonly active = new Map<string, VerificationCheckJob>();
  private readonly pending = new Map<string, number>();
  private readonly preparations = new Map<Promise<unknown>, AbortController>();
  private closed = false;
  /** Includes cached/denied requests whose physical admission failed to release. */
  private readonly admissions = new Map<
    VerificationExecutionAdmission,
    { runId: string; group: string }
  >();
  constructor(dependencies: RunChecksDependencies) {
    this.dependencies = dependencies;
  }

  async request(request: WorkerCheckRequest): Promise<WorkerCheckResult> {
    const deps = this.dependencies;
    const context = this.context(request.token, request.singleUnit);
    if (this.closed || deps.engine.stopping || deps.engine.reconciling)
      throw rejected('daemon is stopping or reconciling; managed checks are closed');
    if (!context.attempt.input.review?.verification)
      throw rejected(
        'Managed checks are not enabled in this legacy snapshot. Use the previous shell/report path without receipts.',
      );
    const definition = authorizeCheck(
      context.state,
      context.group,
      context.attempt,
      request.checkId,
    );
    const execution = deps.execution;
    const gap =
      execution?.capabilityGap() ?? (execution ? null : 'runtime has no supervised check executor');
    if (!execution || gap)
      throw rejected(
        `Managed checks capability gap: ${gap}. Use the previous shell/report path without receipts for legacy snapshots; a managed gate cannot accept that evidence.`,
      );
    // Acquisition may wait for external input protection; never hold engine.serial while waiting.
    const key = `${context.state.run.id}/${context.group.slug}`;
    this.pending.set(key, (this.pending.get(key) ?? 0) + 1);
    const controller = new AbortController();
    const deadline = deps.now() + 30_000;
    const timer = setTimeout(() => controller.abort(), 30_000);
    let settled!: () => void;
    const completed = new Promise<void>((resolve) => {
      settled = resolve;
    });
    this.preparations.set(completed, controller);
    try {
      const admission = await execution.supports(
        context.state,
        context.group,
        context.attempt,
        definition,
        { signal: controller.signal, deadline },
      );
      this.admissions.set(admission, { runId: context.state.run.id, group: context.group.slug });
      try {
        controller.signal.throwIfAborted();
        if (deps.now() >= deadline) throw rejected('managed check preparation timed out');
        return await this.reserve(request, admission, { signal: controller.signal, deadline });
      } catch (error) {
        await this.release(admission);
        throw error;
      }
    } finally {
      clearTimeout(timer);
      this.preparations.delete(completed);
      settled();
      const remaining = this.pending.get(key)! - 1;
      if (remaining) this.pending.set(key, remaining);
      else this.pending.delete(key);
    }
  }

  private async reserve(
    request: WorkerCheckRequest,
    admission: VerificationExecutionAdmission,
    control: { signal: AbortSignal; deadline: number },
  ): Promise<WorkerCheckResult> {
    const deps = this.dependencies;
    const reserved = await deps.engine.serial(async () => {
      control.signal.throwIfAborted();
      if (deps.now() >= control.deadline) throw rejected('managed check preparation timed out');
      if (this.closed || deps.engine.stopping || deps.engine.reconciling)
        throw rejected('daemon is stopping or reconciling; managed checks are closed');
      const context = this.context(request.token, request.singleUnit);
      authorizeCheck(context.state, context.group, context.attempt, request.checkId);
      if (!deps.logs) throw rejected('managed check output storage is unavailable');
      const begun = await beginVerification(
        { engine: deps.engine, now: deps.now, logs: () => deps.logs! },
        context,
        {
          runId: context.state.run.id,
          groupId: context.group.slug,
          attemptSeq: context.attempt.seq,
          generation: context.attempt.generation,
          checkId: request.checkId,
          invocationId: randomUUID(),
          eventId: randomUUID(),
        },
        admission.options,
        admission.redaction,
        {
          ...(request.rerun ? { rerun: request.rerun } : {}),
          ...(this.trustedFinal.has(request.token)
            ? {
                retryFinal: true,
                timeoutMs: Math.max(
                  1,
                  context.group.unitPlan!.final!.reservedMs -
                    (deps.now() - context.group.unitPlan!.final!.startedAt),
                ),
              }
            : {}),
          checkPreparation: () => {
            control.signal.throwIfAborted();
            if (deps.now() >= control.deadline)
              throw rejected('managed check preparation timed out');
            if (this.closed || deps.engine.stopping || deps.engine.reconciling)
              throw rejected('daemon is stopping or reconciling; managed checks are closed');
          },
        },
      );
      const receipt = context.state.verificationReceipts!.find((one) => one.id === begun.id)!;
      return { receipt, created: begun.created === true };
    });
    if (!reserved.created) await this.release(admission);
    else this.launch(request.token, reserved.receipt, admission, request.singleUnit);
    return { receiptId: reserved.receipt.id, status: reserved.receipt.status };
  }

  status(request: Parameters<typeof readCheckStatus>[1]) {
    return readCheckStatus(this.dependencies, request);
  }
  runFinal(
    state: RunState,
    slug: string,
    seq: number,
    beforeStart?: () => Promise<void>,
  ): Promise<void> {
    return runUnitFinal(
      finalCheckContext(state, slug, seq),
      this.dependencies.engine,
      this.dependencies.now,
      this.trustedFinal,
      (request) => this.request(request),
      async (id) => {
        await this.active.get(id)?.promise;
      },
      beforeStart,
    );
  }

  private context(token: string, scope?: UnitScope) {
    return resolveCheckContext(this.dependencies, this.trustedFinal, token, scope);
  }
  readOutput(request: Parameters<typeof readCheckOutput>[1]) {
    return readCheckOutput(this.dependencies, request);
  }
  hasActive(runId: string, group: string): boolean {
    return checksAreActive(runId, group, this.pending, this.admissions, this.active);
  }

  private async release(admission: VerificationExecutionAdmission): Promise<void> {
    await admission.release();
    this.admissions.delete(admission);
  }

  private launch(
    token: string,
    receipt: VerificationReceiptV1,
    admission: VerificationExecutionAdmission,
    singleUnit?: UnitScope,
  ): void {
    const deps = this.dependencies;
    const controller = new AbortController();
    const job = {
      receipt,
      admission,
      controller,
      promise: Promise.resolve() as Promise<unknown>,
      lease: undefined as VerificationExecutionLease | undefined,
      cleaned: false,
      released: false,
      registering: false,
    };
    const promise = executeVerification({
      failureFingerprint: deps.checkFailureFingerprint,
      observe: checkObservation(deps, receipt),
      process: deps.execution!,
      admission,
      receipt,
      logs: deps.logs!,
      deadline: receipt.managed!.deadline,
      hardOutputBytes: 8 * 1024 * 1024,
      signal: controller.signal,
      now: deps.now,
      registering: () => {
        job.registering = true;
      },
      acquired: (lease) => {
        job.lease = lease;
      },
      cleaned: () => {
        job.cleaned = true;
      },
      released: () => {
        job.released = true;
      },
      fence: () =>
        deps.engine.serial(async () => {
          if (deps.engine.stopping) throw rejected('daemon is stopping');
          const current = this.context(token, singleUnit);
          if (
            current.state.run.id !== receipt.runId ||
            current.group.slug !== receipt.groupId ||
            current.attempt.seq !== receipt.attemptSeq ||
            current.attempt.generation !== receipt.generation
          )
            throw rejected('managed check authorization was revoked');
          authorizeCheck(current.state, current.group, current.attempt, receipt.checkId);
        }),
      finish: (facts, losses) =>
        deps.verification.finish(receipt.runId, receipt.id, facts, admission.options, losses),
      interrupted: () => deps.verification.interrupt(receipt.runId, receipt.id),
    })
      .catch((_error: unknown) => {
        // Keep the identity and admission until reconciliation confirms cleanup.
        return !job.cleaned;
      })
      .then((failed) => {
        if (!failed) this.active.delete(receipt.id);
      });
    job.promise = promise;
    this.active.set(receipt.id, job);
    this.admissions.delete(admission);
  }

  /** Called by effects at every lifecycle event; never waits on engine.serial. */
  changed(state: RunState): void {
    this.dependencies.execution?.changed?.(state);
    for (const job of this.active.values()) {
      if (job.receipt.runId !== state.run.id) continue;
      if (!checkStillAuthorized(state, job.receipt)) job.controller.abort();
    }
  }

  async stop(): Promise<void> {
    this.closed = true;
    for (const controller of this.preparations.values()) controller.abort();
    for (const job of this.active.values()) job.controller.abort();
    // An adapter must settle acquisition before shutdown can claim physical cleanup.
    await Promise.allSettled([...this.preparations.keys()]);
    await Promise.all([...this.active.values()].map((job) => job.promise));
    const failures: unknown[] = [];
    for (const [id, job] of this.active)
      try {
        if (!job.released) {
          if (job.registering) {
            await this.dependencies.execution!.reconcile(job.receipt);
            if (job.lease) await job.lease.release({ reconciled: true });
            else await job.admission.release({ reconciled: true });
          } else await job.admission.release();
          job.released = true;
        }
        await this.dependencies.verification.interrupt(job.receipt.runId, id);
        this.active.delete(id);
      } catch (error) {
        failures.push(error);
      }
    for (const admission of this.admissions.keys()) {
      try {
        await this.release(admission);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, 'managed check cleanup failed');
  }

  async recover(): Promise<void> {
    await recoverManagedChecks(this.dependencies);
  }
}
