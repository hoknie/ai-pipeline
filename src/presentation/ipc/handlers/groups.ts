import type { HandlerTable } from './types.ts';
import type { Actor } from '../../../feature/identity/types/index.ts';

function logSubject(actor: Actor, token?: string): string {
  if (token !== undefined) return `worker:${token}`;
  return actor.kind === 'user' ? `user:${actor.user.id}` : actor.kind;
}

/** The groups of a run: their logs, diffs, OpenSpec documents, artifacts and delivery. */
export const groupHandlers = {
  verification_log: (params, { services, actor }) =>
    services.verificationLogs.metadata(
      logSubject(actor, params.token),
      params.scope,
      params.logRef,
    ),
  verification_log_page: (params, { services, actor }) =>
    services.verificationLogs.page(
      logSubject(actor, params.token),
      params.scope,
      params.logRef,
      params.stream,
      params.offset,
      params.limit,
    ),
  group: async (params, { services, snapshots }) =>
    snapshots.group(services.runs.reads.group(params.runId, params.group, params.tailLines)),
  worker_run_show: async (params, { services, snapshots }) => {
    if (
      params.pageBytes !== undefined ||
      params.cursor !== undefined ||
      params.source !== undefined
    ) {
      return services.runs.reads.historyForWorker(params);
    }
    const read = services.runs.reads.forWorker(params);
    return {
      run: snapshots.run(read.state),
      tasks: read.tasks,
      group: read.group ? snapshots.group(read.group) : null,
    };
  },
  transcript: async (params, { services }) => services.runs.reads.transcript(params),
  group_spec: (params, { services }) => services.delivery.diffs.spec(params.runId, params.group),
  group_file_diff: (params, { services }) => services.delivery.diffs.fileDiff(params),
  run_patch: (params, { services }) => services.delivery.patches.runPatch(params.runId),
  group_artifacts: async (params, { services }) => services.artifacts.list(params),
  artifact: (params, { services }) => services.artifacts.content(params),
  artifact_publish: (params, { services }) => services.artifacts.publish(params),
  attachment: async (params, { services }) => {
    const run = services.runs.states.get(params.runId).run;
    const file = await services.attachments.content(params.runId, params.id, run.attachments);
    return {
      fileName: file.fileName,
      mediaType: file.mediaType,
      size: file.size,
      base64: file.bytes.toString('base64'),
    };
  },
  apply: (params, { services }) => services.delivery.deliver.deliver(params),
  run_mark_delivered: (params, { services }) => services.delivery.deliver.markDelivered(params),
} satisfies Partial<HandlerTable>;
