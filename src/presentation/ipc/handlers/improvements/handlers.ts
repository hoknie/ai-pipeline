import { conflict, notFound } from '../../../../platform/errors/index.ts';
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
import { accessDenied } from '../access/guard.ts';
import { canActOnImprovement, canReadImprovement, readableProbeStatus } from './access.ts';
import { detectionView } from './detection.ts';
import { improvementSummary } from '../../views/improvements/summary.ts';
import { researchView } from './research.ts';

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
    return improvementSettingsViewSchema.parse({
      ...services.config.improvementSettings(scope, availability),
      quotas: services.improvementQuotas?.(
        scope.level === 'project' ? scope.repository : undefined,
        scope.level === 'project' ? scope.pipeline : undefined,
      ),
    });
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
        reset: params.reset,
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
    const task = params.sourceTaskId
      ? context.services.queue.store.findItem(params.sourceTaskId)
      : undefined;
    const source =
      (task && task.queue.repository === repository ? task.item.run : null) ??
      (params.sourceTaskId
        ? context.services.runs.states.runOfQueueItem?.(repository, params.sourceTaskId)?.run.id
        : null) ??
      null;
    const resources = (id: string) => ({
      ...improvementResources(
        context.services.improvements.agentBudget.reservations(repository, id),
      ),
      probes: readableProbeStatus(repository, id, context),
    });
    const allowed = state
      .metadata({ ...params, repository })
      .filter(
        (item) => !params.sourceTaskId || (source !== null && item.sourceRootIds.includes(source)),
      )
      .filter((item) => canReadImprovement(item, context));
    const pageView = (page: ReturnType<typeof state.list>) =>
      improvementListResultSchema.parse({
        ...page,
        summary: improvementSummary(allowed),
        detection: detectionView(repository, params.pipeline, context),
        items: page.items.map((item) => ({
          ...improvementStateView(item),
          resources: resources(item.id),
        })),
      });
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
          pipeline: detail.state.pipeline,
          sourceRootIds: detail.state.entities.flatMap((entity) => entity.sourceRootIds),
        },
        context,
      )
    )
      throw notFound('improvements.missing', 'Improvement not found');
    return improvementDetailResultSchema.parse({
      ...improvementDetailView(detail),
      research: await researchView(detail.state, context),
      resources: {
        quotas: context.services.improvementQuotas?.(repository, detail.state.pipeline),
        ...improvementResources(
          context.services.improvements.agentBudget.reservations(repository, params.id),
        ),
        probes: readableProbeStatus(repository, params.id, context),
      },
    });
  },
  improvement_cancel: async (params, context) => {
    const repository = await context.services.registry.resolve(params.repository);
    const services = context.services.improvements;
    const current = services.state.show({ repository, id: params.id }).state;
    if (
      !canReadImprovement(
        { repository, sourceRootIds: current.entities.flatMap((e) => e.sourceRootIds) },
        context,
      )
    )
      throw notFound('improvements.missing', 'Improvement not found');
    if (!canActOnImprovement(repository, current.pipeline, 'improvement.cancel', context))
      throw accessDenied('improvement.cancel', repository);
    if (
      current.stage !== 'cancelled' &&
      params.expectedRevision !== undefined &&
      params.expectedRevision !== current.rev
    )
      throw conflict('improvements.revision', 'Improvement revision conflict');
    // Terminal for this improvement only: the event is journaled, then the pending probe work
    // is withdrawn and the runs that still hold a place are asked to stop. History stays.
    const query = { repository, id: params.id, expectedRevision: params.expectedRevision };
    const reason = { code: params.reason ?? 'cancelled_by_operator' };
    const stoppedRuns = services.probes
      ? await services.probes.cancelCurrent(query, `cancel:${params.id}`, reason)
      : (services.state.cancelCurrent(query, `cancel:${params.id}`, reason), []);
    return improvementCancelResultSchema.parse({
      cancelled: true,
      stoppedRuns: stoppedRuns.filter((id) =>
        canReadImprovement({ repository, sourceRootIds: [id] }, context),
      ),
    });
  },
  improvement_pause: async (params, context) => {
    const repository = await context.services.registry.resolve(params.repository);
    const current = context.services.improvements.state.show({ repository, id: params.id }).state;
    if (
      !canReadImprovement(
        { repository, sourceRootIds: current.entities.flatMap((e) => e.sourceRootIds) },
        context,
      )
    )
      throw notFound('improvements.missing', 'Improvement not found');
    if (!canActOnImprovement(repository, current.pipeline, 'improvement.cancel', context))
      throw accessDenied('improvement.cancel', repository);
    context.services.improvements.state.pauseCurrent({
      repository,
      id: current.id,
      expectedRevision: params.expectedRevision,
    });
    return { paused: true as const };
  },
} satisfies Partial<HandlerTable>;
