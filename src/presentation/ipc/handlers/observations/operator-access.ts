import type { ManagedAction } from '../../../../feature/runs/types/index.ts';
import type { IpcContext } from '../types.ts';
import { run } from '../access/resource.ts';

export const operatorAction = (action: unknown) =>
  action === 'cancel'
    ? 'run.cancel'
    : action === 'continue' || action === 'rerun'
      ? 'run.retry'
      : 'run.configure';

export function permittedActions(context: IpcContext, runId: string, actions: ManagedAction[]) {
  if (context.actor.kind !== 'user') return context.actor.kind === 'local' ? actions : [];
  const { resources } = run({ runId }, context);
  return actions.filter(
    (action) =>
      resources.length > 0 &&
      resources.every((resource) =>
        context.services.access.can(context.actor, operatorAction(action), resource),
      ),
  );
}
