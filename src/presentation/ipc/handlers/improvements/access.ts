import type { ImprovementState } from '../../../../feature/improvements/types/index.ts';
import type { IpcContext } from '../types.ts';
import { run } from '../access/resource.ts';

/** Match execution: project visibility plus the action on its pipeline-scoped resource. */
export function canActOnImprovement(
  repository: string,
  pipeline: string,
  action: string,
  context: IpcContext,
): boolean {
  return (
    context.actor.kind !== 'user' ||
    (context.services.access.can(context.actor, 'project.read', { repository, pipeline }) &&
      (action !== 'config.write' ||
        context.services.access.can(context.actor, 'config.read', { repository, pipeline })) &&
      context.services.access.can(context.actor, action, { repository, pipeline }))
  );
}

/** A status includes child IDs, reasons and spending: withhold it as a unit if any child is hidden. */
export function readableProbeStatus(repository: string, id: string, context: IpcContext) {
  return (context.services.improvements.probes?.status(id) ?? []).filter((probe) =>
    canReadImprovement(
      { repository, sourceRootIds: probe.runIds?.map((r) => r.runId) ?? [] },
      context,
    ),
  );
}

/** Related source tasks are not a back door around run-, author-, tag- or pipeline-scoped rules. */
export function canReadImprovement(
  state: Pick<ImprovementState, 'repository'> & { pipeline?: string; sourceRootIds: string[] },
  context: IpcContext,
): boolean {
  const { actor, services } = context;
  if (actor.kind !== 'user') return true;
  if (!services.access.can(actor, 'project.read', { repository: state.repository })) return false;
  if (
    state.pipeline !== undefined &&
    !services.access.can(actor, 'project.read', {
      repository: state.repository,
      pipeline: state.pipeline,
    })
  )
    return false;
  const roots = new Set(state.sourceRootIds);
  for (const id of roots) {
    const target = run({ runId: id }, context);
    if (target.resources.length === 0) return false;
    if (
      !target.resources.every(
        (resource) =>
          services.access.can(actor, 'project.read', { repository: resource.repository }) &&
          services.access.can(actor, 'run.read', resource),
      )
    )
      return false;
  }
  return true;
}
