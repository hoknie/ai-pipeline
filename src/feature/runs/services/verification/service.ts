import { randomUUID } from 'node:crypto';
import { sameVerificationFacts } from '../../types/verification/equality.ts';
import type { CheckRerun } from '../../types/verification/admission.ts';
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
import { verificationLogScope, type VerificationInputsProvider } from './context.ts';
import { verificationLogDigest } from './integrity.ts';
import { prepareVerificationReport } from './report-preflight.ts';
import { approveVerificationInputs, assertVerificationInvocation } from './inputs.ts';
import { beginVerification } from './begin.ts';
import { verificationInputRevisions } from '../../types/verification/scope/current.ts';
import { readOperatorChecks, readOperatorOutput } from './operator/read.ts';
import { managedStep } from './operator/step.ts';
import { operatorControls } from '../../machine/operator.ts';
import { readManagedWorktree } from '../effects/observations/worktree.ts';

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
  /** An unpersisted observation must not permit a retry to resample different inputs. */
  private readonly observing = new Set<string>();
  constructor(dependencies: RunVerificationDependencies) {
    this.dependencies = dependencies;
  }

  async begin(
    request: VerificationRequest,
    options: VerificationInputOptions,
    redaction: { secrets: readonly string[]; redactionSafe: boolean },
    managed?: { rerun?: CheckRerun },
  ): Promise<{ id: string; logRef: string; created?: boolean }> {
    return this.dependencies.engine.serial(() =>
      beginVerification(
        { ...this.dependencies, logs: () => this.logs() },
        this.attempt(request),
        request,
        options,
        redaction,
        managed,
      ),
    );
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
      const resampled = this.observing.has(id);
      this.observing.add(id);
      await this.dependencies.engine.apply(state, {
        kind: 'verification_observed',
        id,
        scope: receipt,
        observation,
      });
      const after =
        receipt.observation || resampled || losses.length > 0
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
      this.observing.delete(id);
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
        ...verificationInputRevisions(receipt),
      });
    } catch {
      // Deleted/replaced cwd or unreadable inputs do not discard the bound exit event.
      return null;
    }
  }

  /** Assembly/effects only: call after the owner proves physical cleanup, never on a timer alone. */
  async interrupt(runId: string, id: string): Promise<void> {
    await this.dependencies.engine.serial(async () => {
      const state = this.dependencies.states.get(runId);
      const receipt = state.verificationReceipts?.find((r) => r.id === id);
      if (!receipt || receipt.completion) return;
      let digest: string | null = null;
      try {
        const descriptor = await this.logs().seal(receipt.logRef, ['stream-loss']);
        digest = verificationLogDigest(descriptor);
      } catch {
        // An unpublished writer may be lost on restart. Cleanup still closes the intent;
        // no descriptor or success is reconstructed from the current filesystem.
      }
      await this.dependencies.engine.apply(state, {
        kind: 'verification_interrupted',
        id,
        completion: {
          ...(receipt.observation?.facts ?? {
            eventId: randomUUID(),
            endedAt: this.dependencies.now(),
            exitCode: null,
            signal: null,
            timedOut: null,
            cancelled: true,
          }),
          after: null,
          logRef: receipt.logRef,
          logDigest: digest,
          logComplete: false,
        },
      });
    });
  }

  async prepare(state: RunState, event: Event): ReturnType<VerificationPreflight['prepare']> {
    return prepareVerificationReport(this.dependencies, state, event);
  }

  operatorChecks(
    state: RunState,
    group: Parameters<typeof readOperatorChecks>[2],
    scope: Parameters<typeof readOperatorChecks>[3],
    subject: string,
  ) {
    return readOperatorChecks(this.dependencies, state, group, scope, subject);
  }

  operatorOutput(subject: string, scope: Parameters<typeof readOperatorOutput>[3]) {
    return readOperatorOutput(
      this.dependencies,
      this.dependencies.states.get(scope.runId),
      subject,
      scope,
    );
  }

  operatorStep(
    state: RunState,
    group: Parameters<typeof managedStep>[1],
    step: string,
    seq: number | null,
    historical: boolean,
  ) {
    const now = this.dependencies.now();
    const view = managedStep(state, group, step, seq, now, historical);
    if (!view) return;
    const controls = historical
      ? { revision: state.revision ?? 0, actions: [] }
      : operatorControls(state, group.slug, step, now);
    return { ...view, ...controls };
  }

  operatorLiveDiff(
    state: RunState,
    group: Parameters<typeof readManagedWorktree>[1],
    scope: Parameters<typeof readManagedWorktree>[2],
  ) {
    return readManagedWorktree(state, group, scope, () => this.dependencies.now());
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
