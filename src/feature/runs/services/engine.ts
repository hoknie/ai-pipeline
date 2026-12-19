import {
  dispatch,
  planDispatch,
  transition,
  waitKey,
  type Effect,
  type Event,
} from '../machine/index.ts';
import type {
  ObservePort,
  QueueAdvancePort,
  RunNotifyPort,
  RunsPublishPort,
} from '../ports/index.ts';
import type { NetworkSnapshot } from '../../network/types/index.ts';
import {
  type DispatchLimit,
  allGroups,
  limitHolds,
  networkRetryAt,
  type GroupWait,
  type RunState,
} from '../types/index.ts';

import type { RunStates } from './states.ts';
import { restoreState, saveScheduled, terminalRollbackSnapshot } from './unit/rollback.ts';
import type { VerificationPreflight } from './engine/verification.ts';
import { publishDurable } from './engine/publication.ts';
import { observationRollback, publishObservation } from './engine/observations.ts';
import {
  admitOperator,
  needsRuntimeCheck,
  type OperatorAuthority,
  type OperatorEngineCommit,
} from './engine/operator.ts';
import type { OperatorCommand } from '../types/operator/command.ts';
import { rejected } from '../../../platform/errors/index.ts';
import { selectedProbeHolds } from './engine/probe-holds.ts';

export type { VerificationPreflight } from './engine/verification.ts';

/** The longest delay `setTimeout` keeps. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** The contrast probes: a change of a run is their chance to create the next repetition. */
export interface ProbeProgress {
  request(): void;
  /** Live permissions at issuance, not only when the pair was created. */
  issuanceHold?(state: RunState, issuing?: readonly string[]): string | null;
}

/** What carries out the effects the machine returns: the agents, git and the delivery. */
export interface EffectRunner {
  perform(state: RunState, effects: Effect[]): Promise<void>;
  /** An agent runs: a step or the naming of a run. */
  busy(): boolean;
  /** Stops every agent and waits for them to exit. */
  stopAll(): Promise<void>;
}

export interface RunEngineDependencies {
  verification?: VerificationPreflight;
  unavailableRuntimes?: (state: RunState) => ReadonlySet<string>;
  states: RunStates;
  now: () => number;
  /** A timer fires this long after a usage limit resets. */
  wakeMarginMs: number;
  queue: QueueAdvancePort;
  observe: ObservePort;
  /** Hears about every saved run, for the notifications. */
  notify: RunNotifyPort;
  publish: RunsPublishPort;
  /** The state of the network now: agents do not start while it is down. */
  network: () => NetworkSnapshot;
  /** What caps the working specialists now: each repository's `swarm.max`, or one machine limit. */
  limit?: () => DispatchLimit;
}

/**
 * The one queue every change of the daemon's state goes through, and the application of
 * `transition`: save, effects, the scheduler, the waits and the wake-up after a usage limit.
 */
export class RunEngine {
  private readonly dependencies: RunEngineDependencies;
  private queue: Promise<unknown> = Promise.resolve();
  private effects: EffectRunner | null = null;
  private probes: ProbeProgress | null = null;
  private halted = false;
  /** Startup reconciliation is not execution authorization and must not dispatch work. */
  reconciling = false;
  /** Queued groups the scheduler holds back, by `waitKey`; recomputed after each `schedule()`. */
  private waits = new Map<string, GroupWait>();
  /** Waits of each unfinished run as text, to tell subscribers when they change. */
  private readonly waitSignature = new Map<string, string>();
  private wakeTimer: NodeJS.Timeout | null = null;

  constructor(dependencies: RunEngineDependencies) {
    this.dependencies = dependencies;
  }

  /** The runner of effects; set once, right after both are built. */
  attach(effects: EffectRunner): void {
    this.effects = effects;
  }

  /** The probes; set once, right after both are built. */
  readonly attachProbes = (probes: ProbeProgress): void => {
    this.probes = probes;
  };

  /** The daemon is stopping: nothing new starts. */
  get stopping(): boolean {
    return this.halted;
  }

  /** Runs `work` after everything queued before it. */
  serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Caller holds the serial queue. A replay remains available while the daemon drains. */
  readonly admitOperator = (request: OperatorCommand, authority: OperatorAuthority) => {
    const admission = admitOperator(
      this.dependencies.states,
      request,
      authority,
      this.dependencies.now(),
    );
    if (!('replay' in admission) && (this.halted || this.reconciling))
      throw rejected('daemon is stopping or reconciling');
    return admission;
  };

  async apply(state: RunState, event: Event, operator?: OperatorEngineCommit): Promise<void> {
    const previousTerminal = terminalRollbackSnapshot(state, event, operator !== undefined);
    const prepared = this.dependencies.verification
      ? await this.dependencies.verification.prepare(state, event)
      : undefined;
    const previousReceipts = state.verificationReceipts;
    const rollbackObservations = observationRollback(state);
    const previousUnits =
      event.kind.startsWith('unit_') || event.kind === 'attempt_exited'
        ? allGroups(state).map((group) => ({ group, unit: structuredClone(group.singleUnit) }))
        : [];
    let effects: Effect[];
    try {
      if (operator) {
        operator.authorize();
        if (this.halted || this.reconciling) throw rejected('daemon is stopping or reconciling');
      }
      const unavailable = needsRuntimeCheck(state, event)
        ? this.dependencies.unavailableRuntimes?.(state)
        : undefined;
      effects = transition(state, event, this.dependencies.now(), prepared?.context, unavailable);
      this.dependencies.states.write(state, operator?.record);
    } catch (error) {
      rollbackObservations();
      if (previousTerminal) restoreState(state, previousTerminal);
      for (const { group, unit } of previousUnits) group.singleUnit = unit;
      if (event.kind.startsWith('verification_')) state.verificationReceipts = previousReceipts;
      throw error;
    } finally {
      if (prepared) await prepared.release();
    }
    if (publishObservation(state, event, this.dependencies.publish)) return;
    // Most receipt events only publish evidence. A pre-review stop must reach the
    // runtime after its intent is durable, before any replacement is scheduled.
    if (
      (event.kind.startsWith('verification_') && !effects.some((e) => e.kind === 'stop_attempt')) ||
      (event.kind.startsWith('unit_') &&
        event.kind !== 'unit_writer_exited' &&
        event.kind !== 'unit_final_finished')
    ) {
      this.publishSaved(state);
      return;
    }
    // Durable state must never be rolled back in memory by a failed subscriber.
    this.publishSaved(state);
    await this.runner().perform(state, effects);
    await this.schedule();
  }

  /** Writes the run and tells the clients, the queue and the observers. */
  save(state: RunState): void {
    this.dependencies.states.write(state);
    this.publishSaved(state);
  }

  private publishSaved(state: RunState): void {
    const { publish, queue, observe, notify } = this.dependencies;
    publishDurable([
      () => publish.runSaved(state),
      () => queue.runChanged(state),
      () => notify.runChanged(state),
      () => observe.request(),
      () => this.probes?.request(),
    ]);
  }

  async schedule(): Promise<void> {
    if (this.halted || this.reconciling) return;
    const { states, now } = this.dependencies;
    try {
      const all = states.all();
      const active = all.filter((state) => state.run.finishedAt === null);
      // Dispatch can make a terminal policy decision without starting a process.
      // Preserve those machine changes too, without publishing unchanged runs on
      // every wake (publication itself can request another scheduling pass).
      const before = new Map(active.map((state) => [state, structuredClone(state)]));
      // Finished runs too: a usage limit of a failed run still holds its runtime.
      const effects = dispatch(
        all,
        now(),
        this.dependencies.network(),
        this.dependencies.limit?.(),
        this.probeHolds(all),
      );
      const owners = new Set(effects.map((effect) => effect.run));
      const { saved, failure } = saveScheduled(before, owners, this.save.bind(this));
      this.armWake();
      // A later run's failed write cannot strand an already durable admission.
      // Unacknowledged runs were rolled back and must not execute their effects.
      for (const effect of effects) {
        const state = all.find((candidate) => candidate.run.id === effect.run);
        if (state && saved.has(state)) await this.runner().perform(state, [effect]);
      }
      if (failure) throw failure.error;
    } finally {
      this.refreshWaits();
    }
  }

  /** The wait of a queued group, or null when it may start. */
  readonly waitOf = (run: string, slug: string): GroupWait | null =>
    this.waits.get(waitKey(run, slug)) ?? null;

  /**
   * Sets the timer to the nearest moment a usage limit resets, a pause after a network failure or
   * a failed repair ends: a held runtime may start its steps again, a queue stopped by the limit
   * may start by itself, and the observers look at the incidents again.
   */
  armWake(): void {
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = null;
    if (this.halted) return;
    const { states, now, wakeMarginMs, queue } = this.dependencies;
    const moment = now();
    const unfinished = states.all().filter((state) => state.run.finishedAt === null);
    const retries = unfinished
      .flatMap((state) => allGroups(state).map((group) => networkRetryAt(group)))
      .filter((at): at is number => at !== null && at > moment);
    // The end of a pause after a failed repair, and the end of the window of repairs: the
    // observers look at the incidents again. Finished runs too: a pause or a window still holds
    // the incidents of the task.
    const repairs = states
      .all()
      .filter((state) => state.run.repair.allowed && state.run.repair.incident === null)
      .flatMap((state) => {
        const { retryAt, series } = state.run.repair;
        return series === null ? [retryAt] : [retryAt, series.windowAt];
      })
      .filter((at): at is number => at !== null && at > moment);
    const moments = [
      ...limitHolds(states.all(), moment).values(),
      ...retries,
      ...repairs,
      ...queue.wakeMoments(),
    ];
    if (moments.length === 0) return;
    const delay = Math.min(Math.max(Math.min(...moments) - moment, 0) + wakeMarginMs, MAX_TIMER_MS);
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null;
      void this.serial(() => this.wake()).catch(() => undefined);
    }, delay);
    this.wakeTimer.unref();
  }

  /** Starts the steps whose usage limit reset and the queues that resume after it. */
  async wake(): Promise<void> {
    if (this.halted) return;
    await this.schedule();
    await this.dependencies.queue.resume('wake');
    this.dependencies.observe.request();
    this.armWake();
  }

  /** An agent runs (a step or the naming of a run) or a group merges. */
  busy(): boolean {
    if (this.runner().busy()) return true;
    return this.dependencies.states
      .all()
      .some(
        (state) =>
          state.run.finishedAt === null && allGroups(state).some((group) => group.mergeInFlight),
      );
  }

  /** Nothing new starts from now on; the wake-up timer is dropped. */
  halt(): void {
    this.halted = true;
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = null;
  }

  /** Whether the timer for the next wake-up is currently set. */
  hasWakeTimer(): boolean {
    return this.wakeTimer !== null;
  }

  /** Stops the agents and waits for the work already queued. */
  async drain(): Promise<void> {
    await this.runner().stopAll();
    await this.queue.catch(() => undefined);
  }

  /** Recomputes which queued groups wait, and tells subscribers about runs whose waits changed. */
  private refreshWaits(): void {
    const states = this.dependencies.states.all();
    this.waits = planDispatch(
      states,
      this.dependencies.now(),
      this.dependencies.network(),
      this.dependencies.limit?.(),
      this.probeHolds(states),
    ).waits;
    const changed: RunState[] = [];
    const repositories = new Set<string>();
    for (const state of states) {
      const id = state.run.id;
      const prefix = `${id}/`;
      const signature =
        state.run.finishedAt === null
          ? [...this.waits]
              .filter(([key]) => key.startsWith(prefix))
              .map(([key, wait]) => `${key}:${JSON.stringify(wait)}`)
              .sort()
              .join('|')
          : '';
      const known = this.waitSignature.get(id) ?? '';
      if (signature === known) continue;
      if (signature === '') this.waitSignature.delete(id);
      else this.waitSignature.set(id, signature);
      changed.push(state);
      repositories.add(state.run.repository);
    }
    if (changed.length > 0) this.dependencies.publish.waitsChanged(changed, repositories);
  }

  private runner(): EffectRunner {
    if (this.effects === null) throw new Error('the runner of effects is not attached');
    return this.effects;
  }

  private probeHolds(states: RunState[]): Set<string> {
    return selectedProbeHolds(
      (blocked) =>
        planDispatch(
          states,
          this.dependencies.now(),
          this.dependencies.network(),
          this.dependencies.limit?.(),
          blocked,
        ),
      this.probes?.issuanceHold?.bind(this.probes),
    );
  }
}
