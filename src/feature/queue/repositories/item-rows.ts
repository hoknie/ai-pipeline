import { nullable, parse, text, type Row } from '../../../platform/sqlite/index.ts';
import { readImplementationProgress } from '../../runs/types/index.ts';
import { DELIVERY_MODES } from '../../swarm-config/types/index.ts';
import type { QueueItem } from '../types/index.ts';

export function hydrateItem(item: Row, after: string[]): QueueItem {
  const escalation = nullable<NonNullable<QueueItem['unitEscalation']>>(
    item.unit_escalation_json ?? null,
  );
  const policy = nullable<unknown>(item.implementation_progress_json ?? null);
  const template = nullable<NonNullable<QueueItem['managedTemplate']>>(
    item.managed_template_json ?? null,
  );
  const observations = nullable<NonNullable<QueueItem['progressObservations']>>(
    item.progress_observations_json ?? null,
  );
  return {
    ...(policy === null ? {} : { implementationProgress: readImplementationProgress(policy) }),
    ...(escalation === null ? {} : { unitEscalation: escalation }),
    ...(template === null ? {} : { managedTemplate: template }),
    id: String(item.id),
    number: Number(item.number),
    pipeline: String(item.pipeline),
    variant: item.variant === null || item.variant === undefined ? 'default' : String(item.variant),
    provider: text(item.provider ?? null),
    author: text(item.author_id ?? null),
    createdBySystem: Number(item.created_by_system ?? 0) === 1,
    task: text(item.task ?? null),
    groups: nullable(item.groups_json ?? null),
    ...(observations ? { progressObservations: observations } : {}),
    ...(item.unit_plan_json && item.unit_plan_json !== 'null'
      ? { unitPlan: parse<NonNullable<QueueItem['unitPlan']>>(item.unit_plan_json) }
      : {}),
    ...(item.implementation_continuation_json
      ? {
          implementationContinuation:
            nullable<NonNullable<QueueItem['implementationContinuation']>>(
              item.implementation_continuation_json,
            ) ?? undefined,
        }
      : {}),
    ...(item.single_unit_json
      ? {
          singleUnit:
            nullable<NonNullable<QueueItem['singleUnit']>>(item.single_unit_json) ?? undefined,
        }
      : {}),
    title: text(item.title ?? null),
    autoDeliver:
      item.auto_deliver === null || item.auto_deliver === undefined
        ? null
        : Number(item.auto_deliver) === 1,
    deliveryMode: DELIVERY_MODES.find((mode) => mode === item.delivery_mode) ?? null,
    deliveryBranch: nullable(item.delivery_branch_json ?? null),
    tags: item.tags_json ? parse(item.tags_json) : [],
    inheritTags: Number(item.inherit_tags ?? 1) === 1,
    skip: item.skip_json ? parse(item.skip_json) : [],
    after,
    postponed: Number(item.postponed ?? 0) === 1,
    createdAt: Number(item.created_at),
    error: text(item.error ?? null),
    run: text(item.run_id ?? null),
    ...(item.global_position === null || item.global_position === undefined
      ? {}
      : { globalPosition: Number(item.global_position) }),
  };
}
