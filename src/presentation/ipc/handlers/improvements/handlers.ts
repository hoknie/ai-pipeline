import { notFound } from '../../../../platform/errors/index.ts';
import {
  improvementSettingsViewSchema,
  improvementSettingsResultSchema,
  improvementListResultSchema,
  improvementDetailResultSchema,
  improvementCancelResultSchema,
} from '../../contract/index.ts';
import { improvementResources } from '../../views/improvements/resources.ts';
import { improvementDetailView, improvementStateView } from '../../views/improvements/state.ts';
import type { HandlerTable } from '../types.ts';
import { canReadImprovement } from './access.ts';
import { detectionView } from './detection.ts';

export const improvementHandlers = {
  improvement_settings_get: async (params, { services }) => {
    const scope =
      params.scope === 'global'
        ? { level: 'global' as const }
        : {
            level: 'project' as const,
            repository: await services.registry.resolve(params.repository),
            ...(params.pipeline === undefined ? {} : { pipeline: params.pipeline }),
          };
    const availability =
      scope.level === 'project'
        ? await services.improvementAvailability(scope.repository)
        : undefined;
    return improvementSettingsViewSchema.parse(
      services.config.improvementSettings(scope, availability),
    );
  },
  improvement_settings_set: async (params, { services }) => {
    const scope =
      params.scope === 'global'
        ? { level: 'global' as const }
        : {
            level: 'project' as const,
            repository: await services.registry.resolve(params.repository),
          };
    const result = improvementSettingsResultSchema.parse(
      await services.edits.improvements({
        scope,
        patch: params.patch,
        expectedRevision: params.expectedRevision,
      }),
    );
    if (result.ok && scope.level === 'project') {
      await services.improvementAvailability(scope.repository);
    }
    return result;
  },
  improvement_list: async (params, context) => {
    const repository = await context.services.registry.resolve(params.repository);
    const { state } = context.services.improvements;
    const resources = (id: string) => ({
      ...improvementResources(
        context.services.improvements.agentBudget.reservations(repository, id),
      ),
      probes: context.services.improvements.probes?.status(id) ?? [],
    });
    const pageView = (page: ReturnType<typeof state.list>) =>
      improvementListResultSchema.parse({
        ...page,
        detection: detectionView(repository, params.pipeline, context),
        items: page.items.map((item) => ({
          ...improvementStateView(item),
          resources: resources(item.id),
        })),
      });
    if (context.actor.kind !== 'user') return pageView(state.list({ ...params, repository }));
    const allowed = state
      .metadata({ ...params, repository })
      .filter((item) => canReadImprovement(item, context));
    const start = params.offset ?? 0;
    const limit = params.limit ?? 50;
    return pageView({
      items: allowed
        .slice(start, start + limit)
        .map((item) => state.show({ repository, id: item.id }).state),
      total: allowed.length,
      offset: start,
      limit,
    });
  },
  improvement_show: async (params, context) => {
    const repository = await context.services.registry.resolve(params.repository);
    const detail = context.services.improvements.state.show({ repository, id: params.id });
    if (
      !canReadImprovement(
        {
          repository,
          sourceRootIds: detail.state.entities.flatMap((entity) => entity.sourceRootIds),
        },
        context,
      )
    )
      throw notFound('improvements.missing', 'Improvement not found');
    return improvementDetailResultSchema.parse({
      ...improvementDetailView(detail),
      resources: {
        ...improvementResources(
          context.services.improvements.agentBudget.reservations(repository, params.id),
        ),
        probes: context.services.improvements.probes?.status(params.id) ?? [],
      },
    });
  },
  improvement_cancel: async (params, context) => {
    const repository = await context.services.registry.resolve(params.repository);
    const services = context.services.improvements;
    // Terminal for this improvement only: the event is journaled, then the pending probe work
    // is withdrawn and the runs that still hold a place are asked to stop. History stays.
    const query = { repository, id: params.id };
    const reason = { code: params.reason ?? 'cancelled_by_operator' };
    const stoppedRuns = services.probes
      ? await services.probes.cancelCurrent(query, `cancel:${params.id}`, reason)
      : (services.state.cancelCurrent(query, `cancel:${params.id}`, reason), []);
    return improvementCancelResultSchema.parse({ cancelled: true, stoppedRuns });
  },
} satisfies Partial<HandlerTable>;
