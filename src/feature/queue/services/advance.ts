import { randomInt } from 'node:crypto';

import { isRejected, rejected } from '../../../platform/errors/index.ts';
import type { AttachmentService } from '../../attachments/services/index.ts';
import type { RegistryService } from '../../repos/services/index.ts';
import { currentPermissions, type RunsServices } from '../../runs/services/index.ts';
import {
  retryableGroups,
  runCreated,
  type OnLimit,
  type RunCreated,
  type RunRequest,
  type RunState,
} from '../../runs/types/index.ts';
import type { ConfigService } from '../../swarm-config/services/index.ts';
import type { TagCatalogService } from '../../tags/services/index.ts';
import { knownTags } from '../../tags/types/index.ts';
import type { QueueObservePort, RepairPolicyPort } from '../ports/index.ts';
import {
  acknowledgeRun,
  advance,
  autopilotAnswers,
  claimPlace,
  GLOBAL_KEY,
  itemFailed,
  queueItemId,
  queueWakeAt,
  takesTags,
  type GlobalQueue,
  type Queue,
  type QueueItem,
} from '../types/index.ts';

import type { TaskLinks } from './links.ts';
import type { QueueScope } from './scope.ts';
import type { QueueStore } from './store.ts';
import { ensureDeliveryTarget } from './target/target.ts';

export interface QueueAdvanceDependencies {
  store: QueueStore;
  scope: QueueScope;
  registry: RegistryService;
  runs: Pick<RunsServices, 'states' | 'engine' | 'requests'>;
  tags: TagCatalogService;
  attachments: AttachmentService;
  config: ConfigService;
  repair: RepairPolicyPort;
  observe: QueueObservePort;
  links: TaskLinks;
  now: () => number;
}

/** The arguments of `run` that an item of the queue stands for. */
function itemRequest(repository: string, item: QueueItem): RunRequest {
  return {
    repository,
    pipeline: item.pipeline,
    ...(item.singleUnit ? { singleUnit: item.singleUnit } : {}),
    ...(item.unitPlan ? { unitPlan: item.unitPlan } : {}),
    ...(item.implementationProgress ? { implementationProgress: item.implementationProgress } : {}),
    ...(item.unitEscalation ? { unitEscalation: item.unitEscalation } : {}),
    ...(item.managedTemplate ? { managedTemplate: item.managedTemplate } : {}),
    ...(item.progressObservations ? { progressObservations: item.progressObservations } : {}),
    ...(item.implementationContinuation
      ? { implementationContinuation: item.implementationContinuation }
      : {}),
    variant: item.variant,
    ...(item.provider !== null ? { provider: item.provider } : {}),
    ...(item.author !== null ? { author: item.author } : {}),
    ...(item.createdBySystem ? { createdBySystem: true } : {}),
    ...(item.task !== null ? { task: item.task } : {}),
    ...(item.groups !== null ? { groups: item.groups } : {}),
    ...(item.title !== null ? { title: item.title } : {}),
    ...(item.autoDeliver !== null ? { autoDeliver: item.autoDeliver } : {}),
    ...(item.deliveryMode !== null ? { deliveryMode: item.deliveryMode } : {}),
    ...(item.deliveryBranch != null ? { deliveryBranch: item.deliveryBranch } : {}),
    ...(item.skip.length > 0 ? { skip: item.skip } : {}),
  };
}

/** The queue moves on: it starts items, freezes and resumes runs, answers for the autopilot. */
export class QueueAdvance {
  private readonly dependencies: QueueAdvanceDependencies;
  private readonly requested = new Set<string>();

  constructor(dependencies: QueueAdvanceDependencies) {
    this.dependencies = dependencies;
  }

  /** The key of the queue that moves the runs of the repository: the repository, or the global queue. */
  private keyOf(repository: string): string {
    return this.dependencies.scope.current() === 'global' ? GLOBAL_KEY : repository;
  }

  /** A run was saved: the queue of its repository looks at it when it holds or waits for it. */
  runChanged(state: RunState): void {
    const { store } = this.dependencies;
    if (this.keyOf(state.run.repository) === GLOBAL_KEY) {
      const global = store.globalQueue();
      if (
        global.runs.length > 0 ||
        global.skipped.includes(state.run.id) ||
        store.all().some((queue) => queue.items.some((item) => item.after.includes(state.run.id)))
      ) {
        this.request(GLOBAL_KEY);
      }
      return;
    }
    // The queues of other projects whose items wait for this run look at it too.
    for (const waiting of store.lines.waitingFor(state.run.id, state.run.repository)) {
      this.request(waiting.repository);
    }
    const queue = store.get(state.run.repository);
    if (
      queue &&
      (queue.runs.length > 0 ||
        queue.skipped.includes(state.run.id) ||
        queue.items.some((item) => item.after.includes(state.run.id)))
    ) {
      this.request(state.run.repository);
    }
  }

  /** Looks at the queue of the repository (in the global mode, the global queue) once, however many changes arrive meanwhile. */
  request(repository: string): void {
    const { engine } = this.dependencies.runs;
    const key = this.keyOf(repository);
    if (engine.stopping || this.requested.has(key)) return;
    this.requested.add(key);
    void engine
      .serial(async () => {
        this.requested.delete(key);
        if (!engine.stopping) await this.advance(key);
      })
      .catch(() => undefined);
  }

  /** A look at the queue of the repository is pending: the autopilot answers there first. */
  pending(repository: string): boolean {
    return this.requested.has(this.keyOf(repository));
  }

  /** What a usage limit does to the groups of the repository's runs: the queue's setting. */
  onLimitOf(repository: string): OnLimit {
    const { store } = this.dependencies;
    return this.keyOf(repository) === GLOBAL_KEY
      ? store.globalQueue().onLimit
      : store.of(repository).onLimit;
  }

  /** The queues that move runs now: the project queues, or the global queue. */
  private lines(): { key: string; queue: Queue | GlobalQueue }[] {
    const { store } = this.dependencies;
    return this.dependencies.scope.current() === 'global'
      ? [{ key: GLOBAL_KEY, queue: store.globalQueue() }]
      : store.all().map((queue) => ({ key: queue.repository, queue }));
  }

  /** Moments a queue stopped by a usage limit may start again. */
  wakeMoments(): number[] {
    return this.lines().flatMap(({ queue }) => queueWakeAt(queue) ?? []);
  }

  /**
   * The queues move: at the start (`start`) every one that runs, holds runs, has skips or waits
   * for a usage limit; after the limit resets (`wake`) only the stopped ones.
   */
  async resume(mode: 'start' | 'wake' = 'start'): Promise<void> {
    for (const { key, queue } of this.lines()) {
      const moves =
        mode === 'wake'
          ? queue.stop?.kind === 'limit'
          : queue.status === 'running' ||
            queue.runs.length > 0 ||
            queue.skipped.length > 0 ||
            queue.stop?.kind === 'limit';
      if (moves) await this.advance(key);
    }
  }

  /** Moves the queue on; returns the runs created for its items, by item id. */
  async advance(repository: string): Promise<Map<string, RunCreated>> {
    const { store, runs, repair, now, scope, registry } = this.dependencies;
    scope.sync();
    const key = this.keyOf(repository);
    const queue =
      key === GLOBAL_KEY
        ? store.lines.line(
            key,
            (path) => registry.entry(path)?.enabled !== false,
            (path, item) =>
              item.run !== null ||
              takesTags(store.globalQueue().filter, item.tags, this.dependencies.tags.of(path)),
          )
        : store.of(repository);
    const fingerprint = () => JSON.stringify({ ...queue, updatedAt: 0 });
    const before = fingerprint();
    const states = queue.runs.flatMap((id) => runs.states.lookup(id) ?? []);
    // An incident an observer takes does not stop the queue.
    for (const state of states) if (repair.takesIncident(state)) acknowledgeRun(queue, state);
    const lookup = (id: string) => runs.states.lookup(id);
    const returns = queue.items.filter((item) => item.run !== null);
    const { take, freeze, touched } = advance(queue, states, lookup, now(), store.all());
    for (const item of returns) {
      if (item.run !== null && !queue.items.includes(item)) {
        await this.dependencies.links.onStarted(item.id, item.run);
      }
    }
    for (const other of touched) {
      store.save(other);
      this.request(other.repository);
    }
    const changedBefore = fingerprint() !== before;
    for (const id of freeze) await this.freeze(id);
    await this.answerForAutopilot(queue);
    const { started, changed, failed } = await this.takeItems(queue, take);
    if (changedBefore || changed) store.save(queue);
    else store.lines.check(queue);
    if ((take.length > 0 && queue.runs.length > 0) || (failed && queue.status === 'running')) {
      this.request(key);
    }
    runs.engine.armWake();
    // After the autopilot: the incidents it did not answer are the observers'.
    this.dependencies.observe.request();
    return started;
  }

  /** Sets `hold: frozen` on a run the queue has taken off its places for a priority run. */
  async freeze(id: string): Promise<void> {
    const state = this.dependencies.runs.states.lookup(id);
    if (!state) return;
    try {
      await this.dependencies.runs.engine.apply(state, { kind: 'hold', hold: 'frozen' });
    } catch (error) {
      if (!isRejected(error)) throw error;
    }
  }

  /** A priority action: the run takes a place, and the last run that took one may be frozen. */
  async claimPlace(queue: Queue, run: string): Promise<void> {
    const { runs, now } = this.dependencies;
    const moment = now();
    const states = queue.runs.flatMap((id) => runs.states.lookup(id) ?? []);
    const frozen = claimPlace(queue, states, run, queueItemId(moment, randomInt(36 ** 3)), moment);
    if (frozen !== null) await this.freeze(frozen);
  }

  /**
   * Takes a returned run: retries its failed and cancelled groups, and the run holds a place in
   * the queue instead of the item.
   */
  async takeReturned(queue: Queue, item: QueueItem): Promise<RunCreated> {
    const { runs, config, now } = this.dependencies;
    const id = item.run as string;
    const state = runs.states.lookup(id);
    if (!state) throw rejected(`unknown run \`${id}\``);
    const held = state.run.hold !== null;
    if (held) await runs.engine.apply(state, { kind: 'hold', hold: null });
    const groups = retryableGroups(state);
    if (groups.length === 0 && !held) throw rejected('run has no failed or cancelled groups');
    for (const group of groups) {
      const permissions = currentPermissions(config, state);
      await runs.engine.apply(state, { kind: 'retry', group, permissions });
    }
    acknowledgeRun(queue, state);
    await this.started(queue, item.id, id);
    return runCreated(state);
  }

  /** Creates the run of an item of the queue with the item's tags still in the catalog. */
  async createRun(queue: Queue, item: QueueItem): Promise<RunCreated> {
    const { attachments, runs, store } = this.dependencies;
    const repository = store.lines.repositoryOf(queue, item);
    await ensureDeliveryTarget(
      this.dependencies.config,
      repository,
      item.deliveryBranch,
      item.autoDeliver,
      item.deliveryMode,
    );
    const tags = knownTags(this.dependencies.tags.of(repository), item.tags);
    // The run keeps a snapshot of the attachments; the files themselves change owner, not place.
    const files = attachments.listOf(item.id);
    const created = await runs.requests.create(
      { ...itemRequest(repository, item), ...(files.length > 0 ? { attachments: files } : {}) },
      tags,
      item,
    );
    attachments.bindToRun(item.id, created.runId);
    return created;
  }

  /** The item became a run: the items of other projects that waited for it wait for the run, and look again. */
  async started(queue: Queue, item: string, run: string): Promise<void> {
    const { store, links } = this.dependencies;
    for (const other of store.itemStarted(queue, item, run)) this.request(other.repository);
    await links.onStarted(item, run);
  }

  private async answerForAutopilot(queue: Queue): Promise<void> {
    const { runs, config } = this.dependencies;
    const current = queue.runs.flatMap((id) => runs.states.lookup(id) ?? []);
    for (const answer of autopilotAnswers(queue, current)) {
      const state = runs.states.lookup(answer.run);
      if (!state) continue;
      try {
        await runs.engine.apply(state, {
          kind: 'answer',
          group: answer.group,
          answer: answer.answer,
          by: 'autopilot',
          permissions: currentPermissions(config, state),
        });
      } catch (error) {
        if (!isRejected(error)) throw error;
      }
    }
  }

  private async takeItems(queue: Queue, take: QueueItem[]) {
    const { store, now } = this.dependencies;
    const started = new Map<string, RunCreated>();
    let changed = false;
    let failed = false;
    for (const item of take) {
      try {
        if (item.run !== null) {
          await this.takeReturned(queue, item);
        } else {
          const created = await this.createRun(queue, item);
          await this.started(queue, item.id, created.runId);
          started.set(item.id, created);
        }
        store.write(queue);
      } catch (error) {
        itemFailed(queue, item.id, (error as Error).message, now());
        changed = true;
        if (!queue.skipFailed) break;
        failed = true;
        continue;
      }
      changed = true;
    }
    return { started, changed, failed };
  }
}
