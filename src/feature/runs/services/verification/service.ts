import { randomUUID } from 'node:crypto';
import { sameVerificationFacts } from '../../types/verification/equality.ts';
import { verificationLogLosses } from '../../types/verification/logs.ts';
import { rejected } from '../../../../platform/errors/index.ts';
import type { Event } from '../../machine/index.ts';
import type { VerificationLogsPort } from '../../ports/index.ts';
import { findGroup, type RunState } from '../../types/index.ts';
import type {
  VerificationCompletion,
  VerificationReceiptV1,
} from '../../types/verification/receipt.ts';
import {
  collectVerificationInputs,
  type VerificationInputOptions,
} from '../effects/verification-inputs/index.ts';
import type { RunEngine, VerificationPreflight } from '../engine.ts';
import type { RunStates } from '../states.ts';
import {
  verificationScope,
  verificationLogScope,
  type VerificationInputsProvider,
  type VerificationInputLease,
} from './context.ts';
import { intactVerificationLog, verificationLogDigest } from './integrity.ts';
import {
  approveVerificationInputs,
  assertVerificationInvocation,
  verificationInvocationPaths,
} from './inputs.ts';

export interface VerificationRequest {
  runId: string;
  groupId: string;
  attemptSeq: number;
  generation: number | null;
  checkId: string;
  invocationId: string;
  eventId: string;
}

export interface RunVerificationDependencies {
  engine: RunEngine;
  states: RunStates;
  logs?: VerificationLogsPort;
  inputs?: VerificationInputsProvider;
  now(): number;
}

/** Daemon capability, deliberately absent from worker transports. Never starts a command. */
export class RunVerificationService implements VerificationPreflight {
  private readonly dependencies: RunVerificationDependencies;
  constructor(dependencies: RunVerificationDependencies) {
    this.dependencies = dependencies;
  }

  async begin(
    request: VerificationRequest,
    options: VerificationInputOptions,
    redaction: { secrets: readonly string[]; redactionSafe: boolean },
  ): Promise<{ id: string; logRef: string }> {
    return this.dependencies.engine.serial(async () => {
      const { state, group, attempt } = this.attempt(request);
      const policy = attempt.input.review?.verification;
      const definition = policy?.checks.find((check) => check.id === request.checkId);
      if (!policy || !definition || !attempt.input.review?.revision)
        throw rejected('verification requires an approved snapshot catalog');
      const resolvedCwd = await approveVerificationInputs(
        state,
        group,
        options,
        definition.cwd,
        definition.argv,
      );
      const invocationPaths = verificationInvocationPaths(options);
      const previous = state.verificationReceipts?.find(
        (r) => r.provenance.invocationId === request.invocationId,
      );
      if (previous) {
        if (
          previous.provenance.eventId !== request.eventId ||
          previous.checkId !== request.checkId ||
          previous.attemptSeq !== attempt.seq ||
          previous.groupId !== group.slug
        )
          throw rejected('conflicting verification invocation');
        return { id: previous.id, logRef: previous.logRef };
      }
      const before = await collectVerificationInputs({
        ...options,
        checkCatalogRevision: policy.revision,
        planRevision: JSON.stringify(attempt.input.review.revision),
      });
      const scope = verificationScope(state, group, attempt);
      const provenance = {
        channel: 'daemon' as const,
        invocationId: request.invocationId,
        eventId: request.eventId,
      };
      const logRef = await this.logs().begin(
        verificationLogScope({ ...scope, provenance }),
        redaction,
      );
      const start = {
        ...scope,
        v: 1 as const,
        id: randomUUID(),
        checkId: definition.id,
        definition: { source: definition.source, revision: definition.revision },
        argv: [...definition.argv],
        cwd: definition.cwd,
        resolvedCwd,
        invocationPaths,
        before,
        logRef,
        provenance,
        startedAt: this.dependencies.now(),
      };
      await this.dependencies.engine.apply(state, { kind: 'verification_started', start });
      return { id: start.id, logRef };
    });
  }

  async finish(
    runId: string,
    id: string,
    facts: Omit<VerificationCompletion, 'after' | 'logRef' | 'logDigest' | 'logComplete'>,
    options: VerificationInputOptions,
    losses: readonly string[] = [],
  ): Promise<void> {
    await this.dependencies.engine.serial(async () => {
      const state = this.dependencies.states.get(runId);
      const receipt = state.verificationReceipts?.find((r) => r.id === id);
      if (!receipt) throw rejected('unknown verification invocation');
      const observation = { facts, losses: verificationLogLosses(losses) };
      if (receipt.observation && !sameVerificationFacts(receipt.observation, observation))
        throw rejected('conflicting verification completion');
      // Replaying a recorded event must not re-read a changed tree or publish another log.
      if (receipt.completion) {
        const {
          after: _after,
          logRef: _ref,
          logDigest: _digest,
          logComplete: _complete,
          ...recorded
        } = receipt.completion;
        if (!sameVerificationFacts(recorded, facts) || (!receipt.observation && losses.length > 0))
          throw rejected('conflicting verification completion');
        return;
      }
      const group = findGroup(state, receipt.groupId);
      if (!group) throw rejected('unknown verification invocation');
      assertVerificationInvocation(
        state,
        group,
        options,
        receipt.cwd,
        receipt.argv,
        receipt.invocationPaths,
      );
      // Claim durably BEFORE observing the tree. A crash/retry must never resample it.
      await this.dependencies.engine.apply(state, {
        kind: 'verification_observed',
        id,
        scope: receipt,
        observation,
      });
      const after =
        receipt.observation || losses.length > 0
          ? null
          : await this.exitInputs(state, group, receipt, options);
      // A retry after a seal/transaction crash reuses the same immutable descriptor.
      let descriptor;
      const nonce = randomUUID();
      try {
        descriptor = await this.logs().inspect(verificationLogScope(receipt), receipt.logRef);
      } catch {
        descriptor = await this.logs().seal(receipt.logRef, losses, nonce);
      }
      // A seal recovered without a durable terminal event cannot prove which tree was
      // observed at exit. In particular, never resample A after an unrecorded A→B run.
      const complete =
        losses.length === 0 && descriptor.complete && (await this.logs().verify(descriptor));
      await this.dependencies.engine.apply(state, {
        kind: 'verification_finished',
        id,
        scope: receipt,
        completion: {
          ...facts,
          after: descriptor.observationNonce === nonce ? after : null,
          logRef: receipt.logRef,
          logDigest: verificationLogDigest(descriptor),
          logComplete: complete,
        },
      });
    });
  }

  private async exitInputs(
    state: RunState,
    group: NonNullable<ReturnType<typeof findGroup>>,
    receipt: VerificationReceiptV1,
    options: VerificationInputOptions,
  ): Promise<VerificationReceiptV1['before'] | null> {
    try {
      const cwd = await approveVerificationInputs(state, group, options, receipt.cwd, receipt.argv);
      if (cwd !== receipt.resolvedCwd) return null;
      return await collectVerificationInputs({
        ...options,
        argv: receipt.argv,
        cwd: receipt.cwd,
        checkCatalogRevision: receipt.revision,
        planRevision: receipt.inputRev,
      });
    } catch {
      // Deleted/replaced cwd or unreadable inputs do not discard the bound exit event.
      return null;
    }
  }

  async prepare(state: RunState, event: Event): ReturnType<VerificationPreflight['prepare']> {
    if (
      !['report', 'attempt_exited', 'commit_succeeded'].includes(event.kind) ||
      !('group' in event) ||
      !('seq' in event)
    )
      return undefined;
    const group = findGroup(state, event.group);
    const attempt = group?.attempts.find((a) => a.seq === event.seq);
    const policy = attempt?.input.review?.verification;
    if (!group || !attempt || !policy || attempt.input.review?.role !== 'implementation')
      return undefined;
    if (group.attempts.at(-1) !== attempt || group.status !== 'running') return undefined;
    if (
      event.kind === 'attempt_exited' &&
      (event.exit.failure !== null || attempt.status !== 'running')
    )
      return undefined;
    const report = event.kind === 'report' ? event.report : attempt.report;
    if (!report || report.verdict !== 'done') return undefined;
    const ids = new Set(
      report.implementation?.checks.flatMap((check) =>
        'receiptId' in check ? [check.receiptId] : [],
      ) ?? [],
    );
    const receipts = state.verificationReceipts ?? [];
    const current: Record<string, VerificationReceiptV1['before']> = {};
    const intactLogRefs: string[] = [];
    let lease: VerificationInputLease | undefined;
    try {
      if (ids.size) lease = await this.dependencies.inputs?.acquire(state, group, attempt);
      for (const receipt of receipts.filter(
        (r) => ids.has(r.id) && r.groupId === group.slug && r.attemptSeq === attempt.seq,
      )) {
        if (lease) {
          const options = lease.options(receipt);
          await approveVerificationInputs(state, group, options, receipt.cwd, receipt.argv);
          current[receipt.id] = await collectVerificationInputs({
            ...options,
            argv: receipt.argv,
            cwd: receipt.cwd,
            checkCatalogRevision: policy.revision,
            planRevision: JSON.stringify(attempt.input.review!.revision),
          });
        }
        if (
          this.dependencies.logs &&
          (await intactVerificationLog(this.dependencies.logs, receipt))
        )
          intactLogRefs.push(receipt.logRef);
      }
    } catch {
      await lease?.release();
      lease = undefined;
      // An unavailable tree/barrier is unknown evidence, never a lost lifecycle event.
      for (const id of Object.keys(current)) delete current[id];
      intactLogRefs.length = 0;
    }
    return {
      context: {
        policy,
        scope: verificationScope(state, group, attempt),
        receipts,
        current,
        intactLogRefs,
      },
      release: () => lease?.release(),
    };
  }

  private attempt(request: VerificationRequest) {
    const state = this.dependencies.states.get(request.runId);
    const group = findGroup(state, request.groupId);
    const attempt = group?.attempts.at(-1);
    if (
      !group ||
      !attempt ||
      attempt.seq !== request.attemptSeq ||
      attempt.generation !== request.generation ||
      attempt.status !== 'running'
    )
      throw rejected('verification observation has an obsolete or foreign fence');
    return { state, group, attempt };
  }
  private logs(): VerificationLogsPort {
    if (!this.dependencies.logs) throw rejected('verification log storage is unavailable');
    return this.dependencies.logs;
  }
}
