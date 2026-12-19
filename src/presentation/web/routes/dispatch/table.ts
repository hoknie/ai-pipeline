import { configRoutes } from '../config.ts';
import { improvementRoutes } from '../improvements/settings.ts';
import { improvementResearchRoutes } from '../improvements/research.ts';
import {
  improvementDecisionRoutes,
  improvementConfirmationRoute,
} from '../improvements/decisions.ts';
import { providerRoutes } from '../providers/providers.ts';
import { artifactRoute, attachmentRoute, patchRoute } from '../downloads.ts';
import { groupsRoutes } from '../groups.ts';
import { managedStepRoutes } from '../managed/steps.ts';
import { processesRoutes } from '../processes.ts';
import { queueRoutes } from '../queue.ts';
import { directoriesRoute, repositoriesRoute } from '../repositories.ts';
import { runsRoutes } from '../runs.ts';
import { mcpServerRoutes } from '../catalog/mcp-servers.ts';
import { settingsRoutes } from '../settings.ts';
import { observerHistoryRoutes } from '../observers/history.ts';
import { specialistsRoutes } from '../specialists.ts';
import { accessRoutes } from '../access/access.ts';
import { auditRoutes } from '../audit/audit.ts';
import { statsRoutes } from '../stats/stats.ts';
import { uploadRoute } from '../../uploads.ts';
import { systemRoute } from '../system.ts';
import { integrationsRoutes } from '../integrations/integrations.ts';
import { webhooksRoutes } from '../integrations/webhooks.ts';
import { tagsRoutes } from '../tags.ts';
import type { RawRoute, Route, RouteKit } from '../types.ts';

/** The routes of the panel in the order they are tried: raw routes, then the JSON table. */
export function routeTable(kit: RouteKit): { raw: RawRoute[]; table: Route[] } {
  return {
    raw: [
      improvementConfirmationRoute(kit),
      repositoriesRoute(kit),
      directoriesRoute(),
      systemRoute(kit),
      patchRoute(kit),
      artifactRoute(kit),
      attachmentRoute(kit),
      uploadRoute(kit),
    ],
    table: [
      runsRoutes,
      groupsRoutes,
      managedStepRoutes,
      queueRoutes,
      configRoutes,
      improvementRoutes,
      improvementResearchRoutes,
      improvementDecisionRoutes,
      providerRoutes,
      settingsRoutes,
      mcpServerRoutes,
      observerHistoryRoutes,
      specialistsRoutes,
      tagsRoutes,
      processesRoutes,
      statsRoutes,
      auditRoutes,
      accessRoutes,
      integrationsRoutes,
      webhooksRoutes,
    ].flatMap((routes) => routes(kit)),
  };
}
