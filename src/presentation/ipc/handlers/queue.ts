import { authorOf, createdBySystemOf } from '../../../feature/identity/types/index.ts';
import { directoryName } from '../../../feature/repos/types/index.ts';
import { AppError } from '../../../platform/errors/index.ts';
import type { TaskRefsView } from '../contract/index.ts';
import { run, task } from './access/resource.ts';
import { visible } from './access/visible.ts';
import { authorParam } from './access/author.ts';
import type { HandlerTable, IpcContext } from './types.ts';

/** Runs `work` in the queue of the daemon, as every request of the queue does. */
function serial<T>(context: IpcContext, work: () => Promise<T>): Promise<T> {
  return context.services.runs.engine.serial(async () => {
    // The mode may have been changed in the settings file by hand since the last look.
    context.services.queue.scope.sync();
    return work();
  });
}

/** The answer of a queue request; the global queue keeps only the projects the actor reads. */
function queueAnswer(
  context: IpcContext,
  queue: Parameters<IpcContext['snapshots']['queueAnswer']>[0],
) {
  const answer = context.snapshots.queueAnswer(queue);
  if (answer.scope !== 'global') return answer;
  const keep = <T extends { repository: string }>(list: T[]): T[] =>
    visible(context, list, (entry) => entry.repository);
  return {
    ...answer,
    items: keep(answer.items),
    runs: keep(answer.runs),
    skipped: keep(answer.skipped),
  };
}

/** Only the tasks and the runs of the author: the order of the others is not touched. */
function byAuthor<T extends QueueViews>(context: IpcContext, answer: T, author: string): T {
  const { runs } = context.services;
  const own = (run: { id: string }) => runs.states.lookup(run.id)?.run.author === author;
  return {
    ...answer,
    items: answer.items.filter((item) => item.author?.id === author),
    runs: answer.runs.filter(own),
    skipped: answer.skipped.filter(own),
  };
}

type QueueViews = {
  items: { author: { id: string } | null }[];
  runs: { id: string }[];
  skipped: { id: string }[];
};

/** The links of a task; an item that became a run shares them with its run. */
function viewsOfTask(context: IpcContext, id: string) {
  const { queue } = context.services;
  const run = queue.store.findItem(id)?.item.run;
  return queue.links.index.viewsOf(...(run ? [id, run] : [id]));
}

/** Resolve only registered slugs, without registering projects or adding structural links. */
function taskRefs(context: IpcContext, keys: string[]): TaskRefsView {
  const { registry, queue, access } = context.services;
  const projects = new Map(registry.entries().map((entry) => [entry.slug, entry.path]));
  const refs: TaskRefsView['refs'] = [];
  for (const key of new Set(keys)) {
    const match = /^([A-Z0-9][A-Z0-9-]{0,39})-([1-9][0-9]*)$/.exec(key);
    if (!match) continue;
    const repository = projects.get(match[1]!.toLowerCase());
    const number = Number(match[2]);
    if (!repository || !Number.isSafeInteger(number)) continue;
    if (!access.can(context.actor, 'project.read', { repository })) continue;
    let target;
    try {
      target = queue.links.resolveTaskRef(repository, number);
    } catch (error) {
      if (error instanceof AppError) continue;
      throw error;
    }
    const resource =
      target.ref === 'run'
        ? run({ runId: target.id }, context).resources[0]
        : task({ item: target.id }, context).resources[0];
    const action = target.ref === 'run' ? 'run.read' : 'queue.read';
    if (!resource || !access.can(context.actor, action, resource)) continue;
    const info = queue.links.index.describe(target.id);
    if (info.ref === null || info.repository === null) continue;
    refs.push({
      key,
      repository: info.repository,
      id: target.id,
      ref: info.ref,
      title: info.title,
    });
  }
  return { refs };
}

/** The queue of tasks of a repository and the runs it holds. */
export const queueHandlers = {
  task_refs: (params, context) =>
    context.services.runs.engine.serial(async () => taskRefs(context, params.keys)),
  run: (params, context) =>
    serial(context, async () => {
      const queued = await context.services.queue.items.enqueue({
        ...params,
        author: authorOf(context.actor),
        createdBySystem: createdBySystemOf(context.actor),
      });
      return { ...queued, queue: queueAnswer(context, queued.queue) };
    }),
  queue: (params, context) =>
    serial(context, async () => {
      const answer = queueAnswer(
        context,
        await context.services.queue.control.queueOf(params.repository),
      );
      const author = authorParam(context, params.author);
      return author === undefined ? answer : byAuthor(context, answer, author);
    }),
  queues: (_params, context) =>
    serial(context, async () => {
      const { registry, queue } = context.services;
      const labelled = registry
        .entries()
        .filter((entry) => entry.enabled)
        .map((entry) => ({
          path: entry.path,
          label: (entry.name ?? directoryName(entry.path)).toLowerCase(),
        }));
      const readable = visible(context, labelled, (entry) => entry.path);
      readable.sort(
        (left, right) =>
          (left.label < right.label ? -1 : left.label > right.label ? 1 : 0) ||
          (left.path < right.path ? -1 : left.path > right.path ? 1 : 0),
      );
      return readable.map((entry) => context.snapshots.queue(queue.store.of(entry.path)));
    }),
  queue_add: (params, context) =>
    serial(context, async () => {
      const { queue, item } = await context.services.queue.items.add({
        ...params,
        author: authorOf(context.actor),
        createdBySystem: createdBySystemOf(context.actor),
      });
      return { ...queueAnswer(context, queue), item };
    }),
  queue_add_projects: (params, context) =>
    serial(context, () => {
      // The schema refused groups and attachments; they are left out of the typed request.
      const { groups: _groups, attachments: _attachments, ...request } = params;
      return context.services.queue.projects.add({
        ...request,
        author: authorOf(context.actor),
        createdBySystem: createdBySystemOf(context.actor),
      });
    }),
  queue_edit: (params, context) =>
    serial(context, async () =>
      queueAnswer(context, await context.services.queue.edit.edit(params)),
    ),
  queue_remove: (params, context) =>
    serial(context, async () =>
      queueAnswer(context, await context.services.queue.items.remove(params)),
    ),
  queue_start: (params, context) =>
    serial(context, async () =>
      queueAnswer(context, await context.services.queue.control.start(params)),
    ),
  queue_pause: (params, context) =>
    serial(context, async () =>
      queueAnswer(context, await context.services.queue.control.pause(params)),
    ),
  queue_settings: (params, context) =>
    serial(context, async () =>
      queueAnswer(context, await context.services.queue.control.settings(params)),
    ),
  queue_run_now: (params, context) =>
    serial(context, () => context.services.queue.control.runNow(params)),
  queue_return: async (params, context) => {
    const { queue, item } = await context.services.queue.control.returnRun(params);
    return { ...queueAnswer(context, queue), item };
  },
  run_pause: async (params, context) => {
    const { queue, item } = await context.services.queue.control.pauseRun(params);
    return { ...queueAnswer(context, queue), item };
  },
  queue_dismiss: async (params, context) =>
    queueAnswer(context, await context.services.queue.control.dismiss(params)),
  worker_queue_add: async (params, context) => {
    const { queue, item } = await context.services.queue.worker.add(params);
    return { ...queueAnswer(context, queue), item };
  },
  worker_queue_edit: async (params, context) => {
    const { queue, item } = await context.services.queue.worker.edit(params);
    return { ...queueAnswer(context, queue), item };
  },
  worker_queue_remove: async (params, context) => {
    const { queue, item } = await context.services.queue.worker.remove(params);
    return { ...queueAnswer(context, queue), item };
  },
  task_link: (params, context) =>
    serial(context, async () => {
      const source = await context.services.queue.links.link(params);
      return { source, ...viewsOfTask(context, source) };
    }),
  task_unlink: (params, context) =>
    serial(context, async () => {
      const source = await context.services.queue.links.unlink(params);
      return { source, ...viewsOfTask(context, source) };
    }),
} satisfies Partial<HandlerTable>;
