import type { ItemFields, TaskFields } from "../../types/index.ts";

/** The fields of a new item without the tags, which are resolved separately. */
export function fields(
  request: TaskFields & Pick<ItemFields, 'postponed' | 'author' | 'createdBySystem' | 'singleUnit' | 'unitPlan' | 'implementationContinuation' | 'progressObservations' | 'implementationProgress' | 'unitEscalation' | 'managedTemplate'>,
): ItemFields {
  const {
    pipeline,
    variant,
    provider,
    task,
    groups,
    title,
    autoDeliver,
    deliveryMode,
    deliveryBranch,
  } = request;
  const { skip, after, inheritTags, postponed, author, createdBySystem } = request;
  return {
    singleUnit: request.singleUnit,
    unitPlan: request.unitPlan,
    implementationContinuation: request.implementationContinuation,
    progressObservations: request.progressObservations,
    implementationProgress: request.implementationProgress,
    unitEscalation: request.unitEscalation,
    managedTemplate: request.managedTemplate,
    ...{
      pipeline,
      variant,
      provider,
      task,
      groups,
      title,
      autoDeliver,
      deliveryMode,
      deliveryBranch,
    },
    ...{ skip, after, inheritTags, postponed, author, createdBySystem },
  };
}
