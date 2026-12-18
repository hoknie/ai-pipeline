import { RUN_TITLE_LIMIT } from '../../../feature/agents/types/index.ts';
import { RECOMMENDATION_LIMIT } from '../../../feature/runs/types/index.ts';
import {
  afterIds,
  attachmentSources,
  deliveryModeSchema,
  deliveryBranchSchema,
  linkInputs,
  parentRef,
  proposedGroupSchema,
  providerId,
  skipSteps,
  tagNames,
  variantId,
} from './runs.ts';
import { z } from 'zod';
import { singleUnitDescriptorSchema, workerUnitFields } from './unit/schemas.ts';
import { implementationContinuationSchema } from './unit/continuation.ts';
import { implementationProgressSchema, progressObservationsSchema } from './unit/observations.ts';
import { unitEscalationSchema } from './unit/escalation.ts';
import { unitPlanPolicySchema } from './unit/plan.ts';

export const queueRepository = z.string().min(1);

/** A read-only batch; malformed or unknown keys simply have no matching target. */
export const taskRefsParams = z.object({ keys: z.array(z.string().min(1).max(128)).max(100) });

const queueItem = z.string().min(1);

const queueTask = z.string().trim().min(1);

export const queueTitle = z.string().trim().min(1).max(RUN_TITLE_LIMIT);

const queueAddParams = z
  .object({
    repository: queueRepository,
    singleUnit: singleUnitDescriptorSchema.optional(),
    unitPlan: unitPlanPolicySchema.optional(),
    implementationContinuation: implementationContinuationSchema.optional(),
    progressObservations: progressObservationsSchema.optional(),
    implementationProgress: implementationProgressSchema.optional(),
    unitEscalation: unitEscalationSchema.optional(),
    pipeline: z.string().min(1),
    variant: variantId.optional(),
    provider: providerId.nullable().optional(),
    task: queueTask.optional(),
    groups: z.array(proposedGroupSchema).min(1).optional(),
    title: queueTitle.optional(),
    autoDeliver: z.boolean().optional(),
    deliveryMode: deliveryModeSchema.optional(),
    deliveryBranch: deliveryBranchSchema.optional(),
    tags: tagNames.optional(),
    parent: parentRef.optional(),
    skip: skipSteps.optional(),
    after: afterIds.optional(),
    inheritTags: z.boolean().optional(),
    links: linkInputs.optional(),
    postponed: z.boolean().optional(),
    attachments: attachmentSources.optional(),
    allowDuplicate: z.boolean().optional(),
  })
  .refine((params) => (params.task === undefined) !== (params.groups === undefined), {
    message: 'pass either task or groups',
  })
  .refine(
    (params) =>
      !params.implementationContinuation ||
      params.singleUnit !== undefined ||
      params.unitPlan !== undefined,
    {
      path: ['implementationContinuation', 'singleUnit'],
      message: 'singleUnit or unitPlan is required',
    },
  )
  .refine((params) => !params.unitPlan || !params.singleUnit, {
    path: ['unitPlan'],
    message: 'unitPlan and singleUnit are mutually exclusive',
  });

const queueAddProjectsParams = z
  .object({
    repositories: z.array(queueRepository).min(2).max(20),
    pipeline: z.string().min(1),
    variant: variantId.optional(),
    provider: providerId.nullable().optional(),
    task: queueTask,
    title: queueTitle.optional(),
    autoDeliver: z.boolean().optional(),
    deliveryMode: deliveryModeSchema.optional(),
    deliveryBranch: deliveryBranchSchema.optional(),
    skip: skipSteps.optional(),
    after: afterIds.optional(),
    inheritTags: z.boolean().optional(),
    postponed: z.boolean().optional(),
    notes: z.record(queueRepository, z.string()).optional(),
    tag: z.string().optional(),
    chain: z.boolean().optional(),
    allowDuplicate: z.boolean().optional(),
    // Declared only to be refused with a clear message: stripped keys would be dropped silently.
    groups: z.unknown().optional(),
    attachments: z.unknown().optional(),
  })
  .refine((params) => params.groups === undefined && params.attachments === undefined, {
    message: 'groups and attachments are not supported for several projects',
  });

/**
 * A task added by a specialist: the repository is the one of the run the token belongs to. It has
 * no `allowDuplicate`: a specialist changes or removes the waiting task instead.
 */
export const workerQueueAddParams = z
  .object({
    ...workerUnitFields,
    token: z.string().min(1),
    pipeline: z.string().min(1),
    variant: variantId.optional(),
    provider: providerId.nullable().optional(),
    task: queueTask.optional(),
    groups: z.array(proposedGroupSchema).min(1).optional(),
    title: queueTitle.optional(),
    autoDeliver: z.boolean().optional(),
    deliveryMode: deliveryModeSchema.optional(),
    deliveryBranch: deliveryBranchSchema.optional(),
    skip: skipSteps.optional(),
    after: afterIds.optional(),
    links: linkInputs.optional(),
  })
  .refine((params) => (params.task === undefined) !== (params.groups === undefined), {
    message: 'pass either task or groups',
  });

/**
 * A waiting task of its run a specialist changes: the fields it sets when it adds a task. Tags, the
 * parent, the position, `postponed` and attachments are not among them and are dropped.
 */
export const workerQueueEditParams = z
  .object({
    ...workerUnitFields,
    token: z.string().min(1),
    item: queueItem,
    pipeline: z.string().min(1).optional(),
    variant: variantId.optional(),
    provider: providerId.nullable().optional(),
    task: queueTask.optional(),
    groups: z.array(proposedGroupSchema).min(1).optional(),
    title: queueTitle.nullable().optional(),
    autoDeliver: z.boolean().nullable().optional(),
    deliveryMode: deliveryModeSchema.nullable().optional(),
    deliveryBranch: deliveryBranchSchema.nullable().optional(),
    skip: skipSteps.optional(),
    after: afterIds.optional(),
    links: linkInputs.optional(),
  })
  .refine((params) => params.task === undefined || params.groups === undefined, {
    message: 'pass either task or groups',
  })
  .refine(
    ({ token: _token, item: _item, singleUnit: _singleUnit, ...fields }) =>
      Object.values(fields).some((value) => value !== undefined),
    { message: 'pass at least one field to change' },
  );

export const workerQueueRemoveParams = z.object({
  ...workerUnitFields,
  token: z.string().min(1),
  item: queueItem,
});

const queueEditParams = z
  .object({
    repository: queueRepository,
    item: queueItem,
    pipeline: z.string().min(1).optional(),
    variant: variantId.optional(),
    provider: providerId.nullable().optional(),
    task: queueTask.optional(),
    groups: z.array(proposedGroupSchema).min(1).optional(),
    title: queueTitle.nullable().optional(),
    autoDeliver: z.boolean().nullable().optional(),
    deliveryMode: deliveryModeSchema.nullable().optional(),
    deliveryBranch: deliveryBranchSchema.nullable().optional(),
    tags: tagNames.optional(),
    parent: parentRef.nullable().optional(),
    skip: skipSteps.optional(),
    after: afterIds.optional(),
    inheritTags: z.boolean().optional(),
    links: linkInputs.optional(),
    postponed: z.boolean().optional(),
    position: z.number().int().min(1).optional(),
    attach: attachmentSources.optional(),
    detach: z.array(z.string().min(1)).max(50).optional(),
  })
  .refine((params) => params.task === undefined || params.groups === undefined, {
    message: 'pass either task or groups',
  });

const taskLinkParams = z.object({
  source: parentRef,
  kind: z.string().min(1),
  target: parentRef,
  repository: queueRepository.optional(),
});

const queueParallel = z.number().int().min(1).max(20);

export const queueRequests = [
  z.object({ method: z.literal('queues'), params: z.object({}) }),
  z.object({
    method: z.literal('queue'),
    params: z.object({
      repository: queueRepository,
      author: z.string().min(1).max(128).optional(),
    }),
  }),
  z.object({ method: z.literal('queue_add'), params: queueAddParams }),
  z.object({ method: z.literal('queue_add_projects'), params: queueAddProjectsParams }),
  z.object({ method: z.literal('queue_edit'), params: queueEditParams }),
  z.object({
    method: z.literal('queue_remove'),
    params: z.object({ repository: queueRepository, item: queueItem }),
  }),
  z.object({
    method: z.literal('queue_start'),
    params: z.object({ repository: queueRepository, parallel: queueParallel.optional() }),
  }),
  z.object({ method: z.literal('queue_pause'), params: z.object({ repository: queueRepository }) }),
  z.object({
    method: z.literal('queue_settings'),
    params: z
      .object({
        repository: queueRepository,
        parallel: queueParallel.optional(),
        autopilot: z.boolean().optional(),
        autoAnswer: z.boolean().optional(),
        skipFailed: z.boolean().optional(),
        autopilotAnswer: z.string().trim().min(1).max(RECOMMENDATION_LIMIT).nullable().optional(),
        // Checked by the queue, so an unknown value gets its own error.
        onLimit: z.string().optional(),
        filter: z
          .object({
            pipelines: z.array(z.string().min(1)).max(50).optional(),
            tags: z.array(z.string().min(1)).max(50).optional(),
            projects: z.array(z.string().min(1)).max(50).optional(),
          })
          .strict()
          .optional(),
      })
      .refine(
        (params) =>
          params.parallel !== undefined ||
          params.autopilot !== undefined ||
          params.autoAnswer !== undefined ||
          params.skipFailed !== undefined ||
          params.autopilotAnswer !== undefined ||
          params.onLimit !== undefined ||
          params.filter !== undefined,
        {
          message:
            'pass parallel, autopilot, autoAnswer, autopilotAnswer, skipFailed, onLimit or filter',
        },
      ),
  }),
  z.object({
    method: z.literal('queue_return'),
    params: z.object({ runId: z.string().min(1), repository: queueRepository.optional() }),
  }),
  z.object({
    method: z.literal('run_pause'),
    params: z.object({ runId: z.string().min(1), repository: queueRepository.optional() }),
  }),
  z.object({
    method: z.literal('queue_dismiss'),
    params: z.object({ runId: z.string().min(1), repository: queueRepository.optional() }),
  }),
  z.object({
    method: z.literal('queue_run_now'),
    params: z.object({ repository: queueRepository, item: queueItem }),
  }),
  z.object({ method: z.literal('worker_queue_add'), params: workerQueueAddParams }),
  z.object({ method: z.literal('worker_queue_edit'), params: workerQueueEditParams }),
  z.object({ method: z.literal('worker_queue_remove'), params: workerQueueRemoveParams }),
  z.object({ method: z.literal('task_link'), params: taskLinkParams }),
  z.object({ method: z.literal('task_refs'), params: taskRefsParams }),
  z.object({ method: z.literal('task_unlink'), params: taskLinkParams }),
] as const;
