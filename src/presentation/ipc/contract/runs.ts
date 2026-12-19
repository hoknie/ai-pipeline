import { isAbsolute } from 'node:path';

import { RUN_TITLE_LIMIT } from '../../../feature/agents/types/index.ts';
import { HARNESSES, validDeliveryBranchName } from '../../../feature/runs/types/index.ts';
import { DELIVERY_MODES } from '../../../feature/swarm-config/types/index.ts';
import { TAG_NAME_LIMIT } from '../../../feature/tags/types/index.ts';
import { z } from 'zod';
import { singleUnitDescriptorSchema, workerUnitFields } from './unit/schemas.ts';
import { implementationContinuationSchema } from './unit/continuation.ts';
import { unitPlanPolicySchema } from './unit/plan.ts';
import { implementationProgressSchema, progressObservationsSchema } from './unit/observations.ts';
import { unitEscalationSchema } from './unit/escalation.ts';
import { checkOutputParams, operatorParams } from './unit/operator.ts';

const repairActionParams = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('answer'),
    ...workerUnitFields,
    token: z.string().min(1),
    group: z.string().min(1),
    answer: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal('retry'),
    ...workerUnitFields,
    token: z.string().min(1),
    group: z.string().min(1),
    refreshConfig: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('cancel'),
    ...workerUnitFields,
    token: z.string().min(1),
    group: z.string().min(1).optional(),
    reason: z.string().trim().min(1),
  }),
]);

const titleSchema = z.string().trim().min(1).max(RUN_TITLE_LIMIT);

export const target = { runId: z.string().min(1), group: z.string().min(1) };

export const proposedGroupSchema = z.object({
  title: z.string().trim().min(1),
  task: z.string().trim().min(1),
});

/** Tag names, as the user sees them; the daemon resolves them to ids. */
export const tagNames = z.array(z.string().trim().min(1).max(TAG_NAME_LIMIT)).max(20);

/** Ids of pipeline steps a task skips. */
export const skipSteps = z.array(z.string().trim().min(1)).max(50);

/** Ids of queue items or runs a task waits for. */
export const afterIds = z.array(z.string().min(1)).max(50);

export const deliveryModeSchema = z.enum(DELIVERY_MODES);

/** An explicit local branch for automatic commit delivery. */
export const deliveryBranchSchema = z
  .object({
    name: z
      .string()
      .refine(validDeliveryBranchName, { message: 'must be a valid local Git branch name' }),
    strategy: z.enum(['existing', 'create']),
  })
  .strict();

/** Files to attach to a task: absolute paths the daemon can read, each with an optional name. */
export const attachmentSources = z
  .array(z.object({ path: z.string().min(1), name: z.string().min(1).optional() }))
  .max(50);

/** Id of a variant of a pipeline. */
export const variantId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);

/** Id of a provider of the run; the daemon checks that it is known. */
export const providerId = z.string().min(1);

export const parentRef = z.union([z.string().trim().min(1), z.number().int().positive()]);

/** A link of a task: the kind is checked by the queue, so an unknown one gets its own error. */
export const linkInputs = z.array(z.object({ kind: z.string().min(1), target: parentRef })).max(50);

const runParams = z
  .object({
    repository: z.string().min(1),
    singleUnit: singleUnitDescriptorSchema.optional(),
    unitPlan: unitPlanPolicySchema.optional(),
    implementationContinuation: implementationContinuationSchema.optional(),
    progressObservations: progressObservationsSchema.optional(),
    implementationProgress: implementationProgressSchema.optional(),
    unitEscalation: unitEscalationSchema.optional(),
    pipeline: z.string().min(1),
    variant: variantId.optional(),
    provider: providerId.nullable().optional(),
    task: z.string().trim().min(1).optional(),
    groups: z.array(proposedGroupSchema).min(1).optional(),
    title: z.string().trim().min(1).max(RUN_TITLE_LIMIT).optional(),
    autoDeliver: z.boolean().optional(),
    deliveryMode: deliveryModeSchema.optional(),
    deliveryBranch: deliveryBranchSchema.optional(),
    tags: tagNames.optional(),
    parent: parentRef.optional(),
    skip: skipSteps.optional(),
    after: afterIds.optional(),
    inheritTags: z.boolean().optional(),
    links: linkInputs.optional(),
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

export const runsRequests = [
  z.object({
    method: z.literal('run_observations'),
    params: z
      .object({
        runId: z.string().min(1).max(200),
        group: z.string().min(1).max(200),
        attempt: z.number().int().positive().optional(),
        step: z.string().min(1).max(200).optional(),
      })
      .strict(),
  }),
  z.object({ method: z.literal('run_check_output'), params: checkOutputParams }),
  z.object({ method: z.literal('run_operator'), params: operatorParams }),
  z.object({ method: z.literal('run'), params: runParams }),
  z.object({
    method: z.literal('status'),
    params: z
      .object({
        runId: z.string().min(1).optional(),
        /** A user id or `me`: only the runs of this author (server mode). */
        author: z.string().min(1).max(128).optional(),
      })
      .default({}),
  }),
  z.object({
    method: z.literal('finished_runs'),
    params: z
      .object({
        limit: z.number().int().min(1).max(100).default(15),
        before: z.string().min(1).optional(),
        repository: z
          .string()
          .min(1)
          .refine((value) => isAbsolute(value), { message: 'repository must be an absolute path' })
          .optional(),
        author: z.string().min(1).max(128).optional(),
      })
      .default({ limit: 15 }),
  }),
  z.object({
    method: z.literal('run_patch'),
    params: z.object({ runId: z.string().min(1) }),
  }),
  z.object({
    method: z.literal('cancel'),
    params: z.object({
      runId: z.string().min(1),
      group: z.string().min(1).optional(),
      legacyGroup: z.literal(true).optional(),
    }),
  }),
  z.object({
    method: z.literal('retry'),
    params: z.object({
      ...target,
      refreshConfig: z.boolean().optional(),
      continueImplementation: z.boolean().optional(),
      attemptSeq: z.number().int().positive().optional(),
    }),
  }),
  z.object({
    method: z.literal('run_skip'),
    params: z.object({
      runId: z.string().min(1),
      step: z.string().min(1),
      skip: z.boolean(),
    }),
  }),
  z.object({
    method: z.literal('run_variant'),
    params: z.object({ runId: z.string().min(1), variant: z.string().trim().min(1) }),
  }),
  z.object({
    method: z.literal('run_provider'),
    params: z.object({ runId: z.string().min(1), provider: providerId.nullable() }),
  }),
  z.object({
    method: z.literal('run_probe'),
    params: z.object({ runId: z.string().min(1), harness: z.enum(HARNESSES).optional() }),
  }),
  z.object({
    method: z.literal('apply'),
    params: z.object({
      runId: z.string().min(1),
      groups: z.array(z.string().min(1)).optional(),
      force: z.boolean().optional(),
    }),
  }),
  z.object({
    method: z.literal('run_mark_delivered'),
    params: z.object({
      runId: z.string().min(1),
      groups: z.array(z.string().min(1)).optional(),
      /** The result was applied by `aip run apply` on the machine of the caller in this mode; the journal says so. */
      mode: z.enum(['worktree', 'commit']).optional(),
    }),
  }),
  z.object({
    method: z.literal('run_clean'),
    params: z.object({ runId: z.string().min(1), all: z.boolean().optional() }),
  }),
  z.object({
    method: z.literal('run_title'),
    params: z.object({ runId: z.string().min(1), title: titleSchema }),
  }),
  z.object({
    method: z.literal('run_auto_deliver_cancel'),
    params: z.object({ runId: z.string().min(1) }),
  }),
  z.object({ method: z.literal('repair_action'), params: repairActionParams }),
] as const;
