import { randomInt } from 'node:crypto';

import { rejected } from '../../../platform/errors/index.ts';
import type { RegistryService } from '../../repos/services/index.ts';
import {
  currentPermissions,
  currentSpecialists,
  type RunsServices,
} from '../../runs/services/index.ts';
import {
  retryableGroups,
  type OnLimit,
  type RunCreated,
  type RunState,
} from '../../runs/types/index.ts';
import { findPipeline } from '../../swarm-config/types/index.ts';
import type { TagCatalogService } from '../../tags/services/index.ts';
import { cleanName, resolveTags } from '../../tags/types/index.ts';
import type { ConfigService } from '../../swarm-config/services/index.ts';
import {
  adoptRun,
  deferRun,
  dismissRun,
  occupiesSlot,
  pauseQueue,
  pauseRun,
  problemKeys,
  queueItemId,
  returnRun,
  setParallel,
  setQueueSettings,
  startQueue,
  type Queue,
  type QueueChange,
  type QueueSettingsPatch,
  type QueueSettingsRequest,
} from '../types/index.ts';

import type { QueueAdvance } from './advance.ts';
import type { QueueStore } from './store.ts';

export interface QueueControlDependencies {
  store: QueueStore;
  advance: QueueAdvance;
  registry: RegistryService;
  config: ConfigService;
  tags: TagCatalogService;
  runs: Pick<RunsServices, 'states' | 'engine'>;
  now: () => number;
}

/** A run of the request, checked to belong to the repository the client names. */
type RunRef = { runId: string; repository?: string | undefined };

/** Starting, pausing and setting up a queue; returning, pausing and retrying its runs. */
export class QueueControl {
  private readonly dependencies: QueueControlDependencies;

  constructor(dependencies: QueueControlDependencies) {
    this.dependencies = dependencies;
  }

  /**
   * The queue of the repository that holds `path`; in the global mode a line of the global queue,
   * whatever the path is.
   */
  async queueOf(path: string): Promise<Queue> {
    const root = await this.dependencies.registry.rootOf(path);
    return this.dependencies.store.lines.line(root);
  }

  private isGlobal(): boolean {
    return this.dependencies.store.scope() === 'global';
  }

  async start(params: { repository: string; parallel?: number | undefined }): Promise<Queue> {
    const { store, advance, registry, now } = this.dependencies;
    const queue = await this.queueOf(params.repository);
    if (!this.isGlobal()) registry.requireEnabled(queue.repository);
    if (params.parallel !== undefined) setParallel(queue, params.parallel, now());
    startQueue(queue, this.statesOf(queue), now());
    store.save(queue);
    await advance.advance(queue.repository);
    return queue;
  }

  async pause(params: { repository: string }): Promise<Queue> {
    const queue = await this.queueOf(params.repository);
    pauseQueue(queue, this.dependencies.now());
    return this.dependencies.store.save(queue);
  }

  async settings(params: QueueSettingsRequest): Promise<Queue> {
    const { store, advance, now } = this.dependencies;
    const queue = await this.queueOf(params.repository);
    const { parallel, autopilot, autoAnswer, skipFailed, autopilotAnswer } = params;
    const onLimit = params.onLimit as OnLimit | undefined;
    const enablesAutopilot = autopilot === true && !queue.autopilot;
    const global = this.isGlobal()
      ? await this.resolveGlobalFilter(queue, params.filter)
      : undefined;
    const filter = global ? global.patch : this.resolveFilter(queue.repository, params.filter);
    setQueueSettings(
      queue,
      { parallel, autopilot, autoAnswer, skipFailed, autopilotAnswer, onLimit, filter },
      now(),
    );
    // The projects of the filter are stored only after every check of the request has passed.
    if (global?.projects) this.dependencies.store.globalQueue().filter.projects = global.projects;
    if (global?.tags) this.dependencies.store.globalQueue().filter.tags = global.tags;
    const enabled =
      this.isGlobal() || this.dependencies.registry.entry(queue.repository)?.enabled !== false;
    if (enablesAutopilot && enabled && queue.status === 'stopped' && queue.stop === null) {
      startQueue(queue, this.statesOf(queue), now());
    }
    store.save(queue);
    await advance.advance(queue.repository);
    return queue;
  }

  /**
   * The filter of the global queue: pipeline ids are taken as they are, projects are resolved to
   * their paths; tag names are independent of project catalogs. Returns the part the shared rules handle.
   */
  private async resolveGlobalFilter(
    queue: Queue,
    filter: QueueSettingsRequest['filter'],
  ): Promise<
    { patch: QueueSettingsPatch['filter']; projects?: string[]; tags?: string[] } | undefined
  > {
    if (filter === undefined) return undefined;
    const tags =
      filter.tags === undefined
        ? undefined
        : [
            ...new Map(
              filter.tags
                .map((name) => cleanName(name))
                .map((name) => [name.toLocaleLowerCase('und'), name]),
            ).values(),
          ];
    let projects: string[] | undefined;
    if (filter.projects !== undefined) {
      if (queue.status === 'running') {
        throw rejected('queue filter can be changed only while the queue is stopped');
      }
      const resolved = await Promise.all(
        filter.projects.map((project) => this.dependencies.registry.resolve(project)),
      );
      projects = [...new Set(resolved)];
    }
    return {
      patch: { pipelines: filter.pipelines ?? queue.filter.pipelines },
      projects,
      tags,
    };
  }

  /** Checks the pipelines against the configuration and turns tag names into ids. */
  private resolveFilter(
    repository: string,
    filter: QueueSettingsRequest['filter'],
  ): QueueSettingsPatch['filter'] {
    if (filter === undefined) return undefined;
    const { config, tags } = this.dependencies;
    if (filter.pipelines !== undefined && filter.pipelines.length > 0) {
      const loaded = config.load(repository);
      for (const pipeline of filter.pipelines) {
        if (findPipeline(loaded, pipeline)) continue;
        const known = loaded.pipelines.map((candidate) => candidate.id).join(', ') || 'none';
        throw rejected(`unknown pipeline \`${pipeline}\`; known: ${known}`);
      }
    }
    return {
      pipelines: filter.pipelines,
      tags: filter.tags === undefined ? undefined : resolveTags(tags.of(repository), filter.tags),
    };
  }

  /** `queue_run_now`: the item starts at once, taking a place a lower run may give up. */
  async runNow(params: { repository: string; item: string }): Promise<RunCreated> {
    const { store, advance, runs, registry, now } = this.dependencies;
    const queue = await this.queueOf(params.repository);
    const item = queue.items.find((candidate) => candidate.id === params.item);
    if (!item) throw rejected('unknown queue item');
    registry.requireEnabled(store.lines.repositoryOf(queue, item));
    if (item.run !== null) {
      const target = runs.states.lookup(item.run);
      if (!target) throw rejected(`unknown run \`${item.run}\``);
      if (target.run.hold === null && retryableGroups(target).length === 0) {
        throw rejected('run has no failed or cancelled groups');
      }
      await advance.claimPlace(queue, item.run);
      const resumed = await advance.takeReturned(queue, item);
      store.save(queue);
      return resumed;
    }
    const created = await advance.createRun(queue, item);
    await advance.claimPlace(queue, created.runId);
    await advance.started(queue, item.id, created.runId);
    store.save(queue);
    return created;
  }

  /** `queue_return`: the run goes back to the queue as its first item. */
  returnRun(params: RunRef): Promise<QueueChange> {
    return this.withQueue(params, (queue, state, id, moment) => {
      this.dependencies.registry.requireEnabled(state.run.repository);
      return returnRun(queue, state, id, moment);
    });
  }

  /**
   * `run_pause`: the run keeps `hold: paused` and becomes the last item of the queue; the running
   * agents are stopped by the `hold` event, and after run-now the step continues in the same session.
   */
  pauseRun(params: RunRef): Promise<QueueChange> {
    return this.withQueue(params, async (queue, state, id, moment) => {
      const item = pauseRun(queue, state, id, moment);
      await this.dependencies.runs.engine.apply(state, { kind: 'hold', hold: 'paused' });
      return item;
    });
  }

  /** `queue_dismiss`: a skipped run leaves the skipped list. */
  async dismiss(params: RunRef): Promise<Queue> {
    const { queue } = await this.withQueue(params, (queue, state, _id, moment) => {
      dismissRun(queue, state, moment);
      return { id: '' };
    });
    return queue;
  }

  /** `retry`: a direct retry works at once, and the revived run holds a place in the queue. */
  retry(params: {
    runId: string;
    group: string;
    refreshConfig?: boolean | undefined;
    continueImplementation?: boolean | undefined;
    attemptSeq?: number | undefined;
  }) {
    const { runs } = this.dependencies;
    return runs.engine.serial(() => this.retryNow(runs.states.get(params.runId), params));
  }

  /** The retry itself, for callers that already run inside `serial`. */
  async retryNow(
    state: RunState,
    params: {
      group: string;
      refreshConfig?: boolean | undefined;
      continueImplementation?: boolean | undefined;
      attemptSeq?: number | undefined;
      /** `observer`: not a priority action; with no free place the run waits frozen. */
      by?: 'user' | 'observer';
    },
  ): Promise<RunState> {
    const { store, advance, config, runs, registry, now } = this.dependencies;
    registry.requireEnabled(state.run.repository);
    const keys = problemKeys(state);
    // Loaded before the event: a broken configuration refuses the retry with nothing changed.
    const refresh =
      params.refreshConfig === true
        ? { specialists: currentSpecialists(config, state) }
        : { permissions: currentPermissions(config, state) };
    const continuation =
      params.continueImplementation === undefined
        ? {}
        : { continueImplementation: params.continueImplementation };
    const attempt = params.attemptSeq === undefined ? {} : { attemptSeq: params.attemptSeq };
    // A rejected retry leaves the hold in place; the hold is released only after it succeeds.
    const queue = store.lines.line(state.run.repository);
    const moment = now();
    const itemId = queueItemId(moment, randomInt(36 ** 3));
    if (params.by === 'observer') {
      const taken = this.statesOf(queue).filter(occupiesSlot).length;
      const wait = !queue.runs.includes(state.run.id) && taken >= queue.parallel;
      if (wait) {
        // Held in the same transition: no agent starts for a step over the limit.
        await runs.engine.apply(state, {
          kind: 'retry',
          group: params.group,
          ...refresh,
          ...continuation,
          ...attempt,
          hold: 'frozen',
        });
        deferRun(queue, state, keys, itemId, moment);
        store.save(queue);
        advance.request(state.run.repository);
        return state;
      }
    }
    await runs.engine.apply(state, {
      kind: 'retry',
      group: params.group,
      ...refresh,
      ...continuation,
      ...attempt,
    });
    if (state.run.hold !== null) await runs.engine.apply(state, { kind: 'hold', hold: null });
    const claim = { states: this.statesOf(queue), itemId };
    const adopted = adoptRun(
      queue,
      state,
      keys,
      moment,
      params.by === 'observer' ? undefined : claim,
    );
    if (adopted) {
      if (adopted.frozen !== null) await advance.freeze(adopted.frozen);
      store.save(queue);
      advance.request(state.run.repository);
    }
    return state;
  }

  private statesOf(queue: Queue): RunState[] {
    return queue.runs.flatMap((id) => this.dependencies.runs.states.lookup(id) ?? []);
  }

  /** A change of a run in its queue: checked, saved, then the queue advances. */
  private withQueue(
    params: RunRef,
    change: (
      queue: Queue,
      state: RunState,
      id: string,
      moment: number,
    ) => { id: string } | Promise<{ id: string }>,
  ): Promise<QueueChange> {
    const { store, advance, registry, runs, now } = this.dependencies;
    return runs.engine.serial(async () => {
      const state = runs.states.get(params.runId);
      if (params.repository !== undefined) {
        const root = await registry.rootOf(params.repository);
        if (root !== state.run.repository) throw rejected('run belongs to another repository');
      }
      const queue = store.lines.line(state.run.repository);
      const moment = now();
      const item = await change(queue, state, queueItemId(moment, randomInt(36 ** 3)), moment);
      store.save(queue);
      await advance.advance(state.run.repository);
      return { queue, item: item.id };
    });
  }
}
