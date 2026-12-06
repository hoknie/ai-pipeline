import { z } from 'zod';

const text = z.string().min(1);
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const improvementStageSchema = z.enum([
  'observed',
  'analyzing',
  'hypothesis',
  'generating',
  'candidate',
  'probing',
  'evaluated',
  'awaiting_decision',
  'waiting',
  'paused',
  'insufficient',
  'unsafe',
  'accepted',
  'rejected',
  'cancelled',
  'stale',
  'failed',
]);
export const improvementListSchema = z
  .strictObject({
    repository: text,
    pipeline: text.optional(),
    stage: improvementStageSchema.optional(),
    reason: text.optional(),
    sourceRunId: text.optional(),
    sourceTaskId: text.optional(),
    updatedFrom: integer.optional(),
    updatedTo: integer.optional(),
    limit: integer.min(1).max(100).optional(),
    offset: integer.optional(),
  })
  .refine(
    (query) =>
      query.updatedFrom === undefined ||
      query.updatedTo === undefined ||
      query.updatedFrom < query.updatedTo,
    { message: 'Period end must follow its start', path: ['updatedTo'] },
  );
export const improvementShowSchema = z.strictObject({ repository: text, id: text });
export const improvementPauseSchema = z.strictObject({
  repository: text,
  id: text,
  expectedRevision: integer,
});
export const improvementCancelSchema = z.strictObject({
  repository: text,
  id: text,
  reason: text.optional(),
  expectedRevision: integer.optional(),
});

export const improvementReasonSchema = z.strictObject({
  code: text,
  limit: z.number().finite().optional(),
  used: z.number().finite().optional(),
  requested: z.number().finite().optional(),
  scope: text.optional(),
  nextAt: z.number().finite().optional(),
});
const version = {
  repository: text,
  pipeline: text,
  improvementId: text,
  id: text,
  rev: integer,
  policyRevision: text,
  sourceVersions: z.record(z.string(), z.string()),
  sourceRootIds: z.array(text),
};
export const improvementEntitySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...version,
    kind: z.literal('problem'),
    patternKey: text,
    factRefs: z.array(text),
  }),
  z.strictObject({
    ...version,
    kind: z.literal('hypothesis'),
    problemId: text,
    expectedSignal: text,
    patternId: text.optional(),
    sourceIds: z.array(text).optional(),
    evidenceRootIds: z.array(text).optional(),
    hypothesis: text.optional(),
    target: z
      .strictObject({
        pipeline: text,
        step: text,
        changeKind: z.enum(['additional_prompt', 'skill_reference']),
      })
      .optional(),
    predictedSignal: z
      .strictObject({
        code: z.enum(['review_return', 'rejection', 'apply_conflict', 'attempt_limit']),
        direction: z.enum(['increase', 'decrease']),
      })
      .optional(),
  }),
  z.strictObject({
    ...version,
    kind: z.literal('candidate'),
    hypothesisId: text,
    baseDigest: text,
    resultDigest: text,
    // Executable config and its raw diff are private, including in history events.
    baseSnapshot: z.literal(''),
    resultSnapshot: z.literal(''),
    diff: z.literal(''),
    provenance: z
      .strictObject({
        operation: z.discriminatedUnion('kind', [
          z.strictObject({ kind: z.literal('additional_prompt'), text }),
          z.strictObject({
            kind: z.literal('skill_reference'),
            skill: text,
            replaces: text.optional(),
          }),
        ]),
        target: z.strictObject({
          pipeline: text,
          step: text,
          changeKind: z.enum(['additional_prompt', 'skill_reference']),
        }),
        baselineVersions: z.record(z.string(), text),
        evidence: z.array(text),
        expectedSignal: text,
        previousDecisions: z.array(text).optional(),
        generator: z.strictObject({
          id: text,
          model: text,
          schemaVersion: integer,
          attempt: integer.min(1),
          policyRevision: text,
        }),
      })
      .optional(),
  }),
  z.strictObject({
    ...version,
    kind: z.literal('experiment'),
    candidateId: text,
    sourceRootId: text,
    runExperimentId: text,
    admissionId: text,
  }),
  z.strictObject({
    ...version,
    kind: z.literal('proposal'),
    experimentId: text,
    comparisonRef: text,
    recommendation: z.literal('positive'),
  }),
  z.strictObject({
    ...version,
    kind: z.literal('decision'),
    proposalId: text,
    actor: text,
    outcome: z.enum(['accepted', 'rejected']),
    at: z.number().finite(),
    shownDigest: text,
    shownRevision: integer,
  }),
]);
const activeStage = z.enum([
  'observed',
  'analyzing',
  'hypothesis',
  'generating',
  'candidate',
  'probing',
  'evaluated',
  'awaiting_decision',
]);
export const improvementStateSchema = z.strictObject({
  repository: text,
  pipeline: text,
  id: text,
  rev: integer,
  policyRevision: text,
  stage: improvementStageSchema,
  entities: z.array(improvementEntitySchema),
  reason: improvementReasonSchema.optional(),
  suspended: z
    .strictObject({
      from: activeStage,
      reason: improvementReasonSchema,
      nextAt: z.number().finite().optional(),
    })
    .optional(),
  evaluation: z
    .strictObject({ outcome: z.enum(['positive', 'insufficient', 'unsafe']), comparisonRef: text })
    .optional(),
  createdAt: z.number().finite(),
  updatedAt: z.number().finite(),
});

const entityEvent = <T extends string>(type: T, kind: string) =>
  z.strictObject({
    type: z.literal(type),
    entity: improvementEntitySchema.refine((entity) => entity.kind === kind),
  });
const eventSchema = z.union([
  entityEvent('observe', 'problem'),
  entityEvent('hypothesize', 'hypothesis'),
  entityEvent('candidate', 'candidate'),
  entityEvent('probe', 'experiment'),
  entityEvent('propose', 'proposal'),
  entityEvent('decide', 'decision'),
  z.strictObject({ type: z.enum(['analyze', 'generate', 'resume']) }),
  z.strictObject({
    type: z.literal('evaluate'),
    outcome: z.enum(['positive', 'insufficient', 'unsafe']),
    comparisonRef: text,
  }),
  z.strictObject({ type: z.literal('conclude'), outcome: z.enum(['insufficient', 'unsafe']) }),
  z.strictObject({
    type: z.enum(['wait', 'pause']),
    reason: improvementReasonSchema,
    nextAt: z.number().finite().optional(),
  }),
  z.strictObject({ type: z.enum(['cancel', 'stale', 'fail']), reason: improvementReasonSchema }),
]);
export const improvementDetailSchema = z.strictObject({
  state: improvementStateSchema,
  history: z.array(
    z.strictObject({
      eventId: text,
      revision: integer,
      at: z.number().finite(),
      event: eventSchema,
      intent: z
        .strictObject({
          id: text,
          kind: z.enum(['analysis', 'generation', 'probe', 'decision']),
          // Internal work requests may contain executable configuration and secrets.
          payload: z.strictObject({}),
        })
        .optional(),
    }),
  ),
});
export const improvementPageSchema = z.strictObject({
  items: z.array(improvementStateSchema),
  total: integer,
  limit: integer.min(1).max(100),
  offset: integer,
});
export type ImprovementListParams = z.infer<typeof improvementListSchema>;
export type ImprovementShowParams = z.infer<typeof improvementShowSchema>;
export type ImprovementCancelParams = z.infer<typeof improvementCancelSchema>;
export const improvementCancelResultSchema = z.strictObject({
  cancelled: z.literal(true),
  stoppedRuns: z.array(text),
});
