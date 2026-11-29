import type { ImprovementState } from '../../../../feature/improvements/types/index.ts';
import type { IpcContext } from '../types.ts';
import { run } from '../access/resource.ts';

/** Related source tasks are not a back door around run-, author-, tag- or pipeline-scoped rules. */
export function canReadImprovement(
  state: Pick<ImprovementState, 'repository'> & { sourceRootIds: string[] },
  context: IpcContext,
): boolean {
  const { actor, services } = context;
  if (actor.kind !== 'user') return true;
  if (!services.access.can(actor, 'project.read', { repository: state.repository })) return false;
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
