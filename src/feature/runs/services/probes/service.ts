import { rejected } from '../../../../platform/errors/index.ts';
import type { ConfigService } from '../../../swarm-config/services/index.ts';
import type { RunStatsPort } from '../../ports/stats/index.ts';
import { createBatch, missingMembers } from './create-batch.ts';
import { ProbeCompletions } from './completions.ts';
import { automaticHold, issuanceHold, releaseUnstarted } from './admitted/policy.ts';
import { batchDone, spentTokensDetailed } from './progress.ts';
import { restoreActive, reserveProbes, type ProbeAdmissions } from './admission.ts';
import {
  isActive,
  lastRepetition,
  manualFingerprint,
  manualPlan,
  probeView,
  reasonOf,
  specsOf,
  decisionSnapshot,
} from './details/helpers.ts';
import {
  adoptMembers,
  experimentOfAdmitted,
  sourceOfPlan,
  verifyAdmittedIdentity,
} from './admitted/start.ts';
import {
  type ProbeAdmittedStart,
  type ProbeCheck,
  type ProbeExperiment,
  type ProbeLauncher,
  type ProbeQueue,
  type ProbeRunSpec,
  type ProbeStartRequest,
  type ProbeStates,
  type ProbeStore,
  type ProbeView,
  type RunState,
} from '../../types/index.ts';

export interface RunProbesDependencies {
  states: ProbeStates;
  launcher: ProbeLauncher;
  store: ProbeStore;
  config: ConfigService;
  check: ProbeCheck;
  /** The queue every change goes through; it also says when an automatic probe must wait. */
  queue: ProbeQueue;
  now: () => number;
  stats: RunStatsPort;
  /** The admissions of the budget: the reserve of a plan and the restore of an old one. */
  admissions: ProbeAdmissions;
  /** Every run the table of runs names a probe; the restore of the places they took. */
  probeRuns: () => { id: string; probeOf: string; createdAt: number; title: string | null }[];
  verifyInput?: (experiment: ProbeExperiment, source: RunState) => Promise<void>;
}

/**
 * Contrast probes: the same task and base commit with two variants of the harness, compared by the
 * objective signal of their runs. Probes never deliver: a winner is only proposed to a person.
 *
 * The first repetition starts at once; every next one is created after the previous one settles, so
 * the token budget is checked before the experiment spends more. A change of any run asks the
 * probes to advance, including after a restart, where the stored experiments are read again.
 * An admitted automatic plan enters through `startAdmitted`: one id, one reserved plan.
 */
export class RunProbes {
  private readonly dependencies: RunProbesDependencies;
  private readonly active = new Map<string, ProbeExperiment>();
  private readonly completions = new ProbeCompletions();
  private loaded = false;
  private requested = false;

  constructor(dependencies: RunProbesDependencies) {
    this.dependencies = dependencies;
    dependencies.admissions.reserved = (id) => this.completions.reserve(id);
  }

  /** Plans and starts the probes of a run; the plan is checked against the budget first. */
  start(params: ProbeStartRequest): Promise<ProbeView> {
    return this.dependencies.queue.serial(() => this.startManual(params));
  }

  private async startManual(params: ProbeStartRequest): Promise<ProbeView> {
    const prepared = manualPlan(params, this.dependencies);
    const { source, plan, experiment } = prepared;
    experiment.pendingRuns = [];
    // The reservations of the plans of an earlier life are restored before this one is checked.
    this.restore();
    reserveProbes(this.dependencies.admissions, {
      id: experiment.id,
      run: experiment.sourceRun,
      runs: plan.runs.length,
      now: this.dependencies.now(),
      operation: 'manual',
      fingerprint: manualFingerprint(prepared),
    });
    this.savePlan(experiment);
    try {
      await createBatch(
        this.dependencies.launcher,
        this.dependencies.states,
        experiment,
        specsOf(experiment, 1),
        source,
        () => this.dependencies.store.save(experiment),
        this.dependencies.verifyInput,
      );
      this.dependencies.store.save(experiment);
    } catch (error) {
      experiment.stopped = 'creation_failed';
      experiment.stopReason = reasonOf(error);
      this.dependencies.store.save(experiment);
      this.active.delete(experiment.id);
    }
    return probeView(this.dependencies, experiment);
  }

  /**
   * The internal entry of an admitted automatic plan: the reservation is already paid under this
   * id, so nothing is reserved again. The stored experiment of the same id is resumed with the
   * runs its members already have; another content under one id is a conflict, not a replacement.
   */
  async startAdmitted(start: ProbeAdmittedStart): Promise<{
    runIds: { candidate: string; repetition: number; runId: string }[];
  }> {
    this.restore();
    const stored = this.dependencies.store.load(start.id);
    if (stored !== null) verifyAdmittedIdentity(stored, start.fingerprint);
    const experiment =
      stored ??
      experimentOfAdmitted(
        start,
        sourceOfPlan(this.dependencies.states, start),
        this.dependencies.now(),
      );
    verifyAdmittedIdentity(experiment, start.fingerprint);
    adoptMembers(experiment, this.dependencies.probeRuns());
    this.savePlan(experiment, stored === null);
    try {
      await this.advanceOne(experiment);
    } catch (error) {
      experiment.stopped = 'creation_failed';
      experiment.stopReason = reasonOf(error);
      this.dependencies.store.save(experiment);
      this.active.delete(experiment.id);
    }
    return {
      runIds: experiment.runs.map(({ candidate, repetition, runId }) => ({
        candidate,
        repetition,
        runId,
      })),
    };
  }

  /**
   * The cancel of the improvement that owns an admitted experiment: no further batch is created,
   * the runs already out finish and count; the history and the reserve of the budget stay.
   */
  halt(id: string, reason: string): Promise<void> {
    return this.dependencies.queue.serial(async () => {
      const experiment = this.active.get(id) ?? this.dependencies.store.load(id);
      if (!experiment || experiment.stopped !== null) return;
      experiment.stopped = 'cancelled';
      experiment.stopReason = reason;
      this.dependencies.store.save(experiment);
      this.active.delete(id);
    });
  }

  /** Release concurrency only when no durable launch intent has produced a real run. */
  releaseUnstarted(id: string): Promise<void> {
    return releaseUnstarted(this.dependencies, id, () => this.completions.forget(id));
  }

  /** Persist before launching anything, so failed launches leave a discoverable experiment. */
  private savePlan(experiment: ProbeExperiment, fresh = true): void {
    try {
      this.dependencies.store.save(experiment);
    } catch (error) {
      // No launch was attempted: release concurrency, but never refund the admitted plan.
      if (fresh) {
        this.dependencies.admissions.repository.complete(experiment.id);
        this.completions.forget(experiment.id);
      }
      throw error;
    }
    this.active.set(experiment.id, experiment);
    this.completions.experiment(experiment);
  }

  /** The experiment by id, without reading its runs; null when there is none. */
  find(id: string): ProbeExperiment | null {
    return this.dependencies.store.load(id);
  }

  /** Only exact durable member ids identify automatic work; manual probes keep their policy. */
  issuanceHold(state: RunState, issuing: readonly string[] = []): string | null {
    return issuanceHold(this.dependencies, state, issuing, (experiment, reason) =>
      this.wait(experiment, reason),
    );
  }

  /** The comparison of an experiment: the probes still running, or the proposal. */
  async show(id: string): Promise<ProbeView> {
    const experiment = this.dependencies.store.load(id);
    if (experiment === null) throw rejected(`unknown probe experiment \`${id}\``);
    this.request();
    return probeView(this.dependencies, experiment);
  }

  /** Private admission evidence: one owner snapshot, invalidated by executor changes during checks. */
  decisionSnapshot = (id: string) => decisionSnapshot(this.dependencies, id);

  /** A run changed: the probes look at their experiments once, however many changes arrive. */
  request(): void {
    if (this.dependencies.queue.stopping || this.requested) return;
    this.requested = true;
    void this.dependencies.queue
      .serial(async () => {
        try {
          await this.advance();
        } finally {
          this.requested = false;
        }
      })
      .catch(() => undefined);
  }

  /** Creates the next repetition of every stored experiment whose last one has settled. */
  async advance(): Promise<void> {
    if (this.dependencies.queue.stopping) return;
    this.restore();
    for (const experiment of [...this.active.values()]) await this.advanceOne(experiment);
    this.releaseCompleted();
  }

  /**
   * The experiments and the reservations of an older daemon, once, before any new request: after
   * a restart the runner takes them over, and the first admission must see the places they took.
   * A member run that was created without a stored plan is adopted back into its experiment.
   */
  restore(): void {
    if (this.loaded) return;
    this.loaded = true;
    const experiments = this.dependencies.store.list();
    const probeRuns = this.dependencies.probeRuns();
    for (const probe of probeRuns) this.completions.reserve(probe.id);
    for (const experiment of experiments) {
      if (isActive(experiment)) this.active.set(experiment.id, experiment);
      this.completions.experiment(experiment);
      const before = experiment.runs.length;
      adoptMembers(experiment, probeRuns);
      if (experiment.runs.length !== before && this.dependencies.store.load(experiment.id)) {
        this.dependencies.store.save(experiment);
      }
    }
    // The plans admitted before count as admitted: the reservations are written again by their
    // ids, so a restart neither widens the budget nor re-checks an old experiment.
    restoreActive(this.dependencies.admissions, { experiments, probeRuns }, (ids) =>
      this.dependencies.stats.markProbes(ids),
    );
    this.releaseCompleted();
  }

  /** Known terminal experiments and standalone runs, including legacy admissions after restart. */
  completed(): string[] {
    this.restore();
    return this.completions.completed(this.dependencies.states);
  }

  private releaseCompleted(): void {
    for (const id of this.completions.completed(this.dependencies.states)) {
      this.dependencies.admissions.repository.complete(id);
      this.completions.forget(id);
    }
  }

  /**
   * One experiment: complete an interrupted batch, wait for the last repetition to settle, check
   * the budget and create the next one. An automatic plan asks the queue before every batch; a
   * refusal is a visible wait, never a stop of the whole experiment or of the queue itself.
   */
  private async advanceOne(experiment: ProbeExperiment): Promise<void> {
    if (!isActive(experiment)) {
      this.active.delete(experiment.id);
      return;
    }
    if (experiment.automatic === true) {
      const hold = automaticHold(this.dependencies, experiment);
      if (hold !== null) return this.wait(experiment, hold);
    }
    if (experiment.waiting) this.wait(experiment, null);
    const last = lastRepetition(experiment);
    // An interrupted batch is completed before it is waited on: one id per member.
    const pending = missingMembers(experiment, last === 0 ? 1 : last);
    if (pending.length > 0) {
      if (last > 0 && !batchDone(this.dependencies.states, experiment, last)) return;
      return this.create(experiment, pending);
    }
    // The first repetition belongs to `start`; no run yet means nothing to wait for.
    if (last === 0 || !batchDone(this.dependencies.states, experiment, last)) return;
    if (last >= experiment.repetitions) {
      this.active.delete(experiment.id);
      return;
    }
    const limit = experiment.budget.maxTokens;
    if (limit !== null) {
      const spent = spentTokensDetailed(this.dependencies.states, experiment);
      if (spent.unknown || spent.tokens >= limit) {
        experiment.stopped = 'tokens';
        experiment.stopReason = spent.unknown
          ? `the token spend of the last batch is unknown; the ceiling of ${limit} cannot be proven, no further batch is created`
          : null;
        this.dependencies.store.save(experiment);
        this.active.delete(experiment.id);
        return;
      }
    }
    const source = this.dependencies.states.lookup(experiment.sourceRun);
    if (source === undefined) {
      experiment.stopped = 'creation_failed';
      experiment.stopReason = `the source run \`${experiment.sourceRun}\` is gone`;
      this.dependencies.store.save(experiment);
      this.active.delete(experiment.id);
      return;
    }
    await this.create(experiment, specsOf(experiment, last + 1));
  }

  /** A transient hold of an automatic plan: shown in the details, dropped when it clears. */
  private wait(experiment: ProbeExperiment, reason: string | null): void {
    if ((experiment.waiting ?? null) === reason) return;
    experiment.waiting = reason;
    this.dependencies.store.save(experiment);
  }

  /** Creates the missing runs of one repetition; a failure stops the experiment visibly. */
  private async create(experiment: ProbeExperiment, specs: ProbeRunSpec[]): Promise<void> {
    const source = this.dependencies.states.lookup(experiment.sourceRun);
    if (source === undefined) {
      experiment.stopped = 'creation_failed';
      experiment.stopReason = `the source run \`${experiment.sourceRun}\` is gone`;
      this.dependencies.store.save(experiment);
      this.active.delete(experiment.id);
      return;
    }
    try {
      await createBatch(
        this.dependencies.launcher,
        this.dependencies.states,
        experiment,
        specs,
        source,
        () => this.dependencies.store.save(experiment),
        this.dependencies.verifyInput,
      );
    } catch (error) {
      // The launcher may have saved a run before scheduling failed. Keep its exact pending
      // identity retryable: the next pass schedules that same run, never a second effect.
      if (experiment.pendingRuns?.some((run) => this.dependencies.states.lookup(run.runId))) {
        this.wait(experiment, `retrying probe scheduling: ${reasonOf(error)}`);
        return;
      }
      experiment.stopped = 'creation_failed';
      experiment.stopReason = reasonOf(error);
      this.dependencies.store.save(experiment);
      this.active.delete(experiment.id);
      return;
    }
    this.dependencies.store.save(experiment);
  }
}
