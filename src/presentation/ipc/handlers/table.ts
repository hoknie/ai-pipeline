import type { Method, Request } from '../contract/index.ts';
import { rejected } from '../../../platform/errors/index.ts';

import { auditHandlers, audited } from './audit/index.ts';
import { configHandlers } from './config.ts';
import { checkHandlers } from './checks/handlers.ts';
import { groupHandlers } from './groups.ts';
import { accessHandlers, guard } from './access/index.ts';
import { requireImprovementUser } from './access/guard.ts';
import { identityHandlers } from './identity/index.ts';
import { improvementHandlers } from './improvements/handlers.ts';
import { improvementDecisionHandlers } from './improvements/decisions.ts';
import {
  integrationHandlers,
  notificationHandlers,
  remoteHandlers,
  inboundHandlers,
  webhookHandlers,
  skillHandlers,
} from './integrations/index.ts';
import { observerHandlers } from './observers.ts';
import { lessonsHandlers } from './lessons.ts';
import { probeHandlers } from './probe/index.ts';
import { providerHandlers } from './providers.ts';
import { queueHandlers } from './queue.ts';
import { repositoryHandlers } from './repositories.ts';
import { runHandlers } from './runs.ts';
import { statsHandlers } from './stats.ts';
import { systemHandlers } from './system.ts';
import type { Handler, HandlerTable, IpcContext } from './types.ts';

/** Every method of the daemon and its handler. */
export const handlers: HandlerTable = {
  ...systemHandlers,
  ...checkHandlers,
  ...repositoryHandlers,
  ...integrationHandlers,
  ...skillHandlers,
  ...notificationHandlers,
  ...remoteHandlers,
  ...inboundHandlers,
  ...webhookHandlers,
  ...observerHandlers,
  ...configHandlers,
  ...providerHandlers,
  ...runHandlers,
  ...lessonsHandlers,
  ...probeHandlers,
  ...groupHandlers,
  ...queueHandlers,
  ...statsHandlers,
  ...identityHandlers,
  ...improvementHandlers,
  ...improvementDecisionHandlers,
  ...auditHandlers,
  ...accessHandlers,
};

/** Answers a request with the handler of its method; in server mode the journal records the calls that change something. */
export function handle(request: Request, context: IpcContext): Promise<unknown> {
  return audited(request, context, async () => {
    requireImprovementUser(request, context);
    if (
      request.method.startsWith('improvement_') &&
      context.services.improvementsEnabled === true &&
      'repository' in request.params &&
      typeof request.params.repository === 'string'
    ) {
      request = {
        ...request,
        params: {
          ...request.params,
          repository: await context.services.registry.resolve(request.params.repository),
        },
      } as Request;
    }
    guard(request, context);
    if (request.method.startsWith('improvement_') && context.services.improvementsEnabled !== true)
      throw rejected('Improvements are disabled');
    const handler = handlers[request.method] as Handler<Method>;
    return handler(request.params as never, context);
  });
}
