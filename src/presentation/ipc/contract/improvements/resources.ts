import { z } from 'zod';
import {
  improvementDetailSchema,
  improvementPageSchema,
  improvementStateSchema,
  improvementReasonSchema,
} from './state.ts';
import { detectionViewSchema } from './detection.ts';
import { researchViewSchema } from './research.ts';
import { improvementQuotaSchema } from './quotas.ts';

const amount = z.number().finite().nonnegative();
const counter = amount.int().max(Number.MAX_SAFE_INTEGER);
const reservationSchema = z.strictObject({
  id: z.string(),
  stage: z.enum(['analysis', 'generation']),
  attempt: counter.min(1),
  repository: z.string(),
  fingerprint: z.string(),
  admittedAt: z.number().finite(),
  timeoutMs: amount.positive(),
  reserved: amount,
  reservedTokens: counter.nullable(),
  finishedAt: z.number().finite().nullable(),
  measured: amount.nullable(),
  measuredTokens: counter.nullable(),
});
const usageSchema = z.strictObject({
  reserved: amount,
  reservedTokens: counter.nullable(),
  measured: amount.nullable(),
  measuredTokens: counter.nullable(),
  unknown: counter,
  unknownTokens: counter,
});
export const improvementResourcesSchema = z.strictObject({
  quotas: z.array(improvementQuotaSchema).optional(),
  reservations: z.array(reservationSchema),
  usage: z.strictObject({ analysis: usageSchema, generation: usageSchema }),
  probes: z
    .array(
      z.strictObject({
        id: z.string(),
        status: z.enum(['planned', 'admitted', 'running', 'done', 'cancelled']),
        experimentId: z.string(),
        reason: z.string().nullable(),
        admissionReason: improvementReasonSchema.optional(),
        spent: z
          .strictObject({ runs: counter, tokens: counter, unknownTokens: z.boolean() })
          .optional(),
        runIds: z
          .array(
            z.strictObject({
              candidate: z.string(),
              repetition: counter.min(1),
              runId: z.string(),
            }),
          )
          .optional(),
        comparisonRef: z.string().nullable(),
      }),
    )
    .optional(),
});
export const improvementListResultSchema = improvementPageSchema.extend({
  summary: z.strictObject({
    problems: counter,
    hypotheses: counter,
    experiments: counter,
    awaitingDecision: counter,
    accepted: counter,
    rejected: counter,
  }),
  items: z.array(improvementStateSchema.extend({ resources: improvementResourcesSchema })),
  detection: z.array(detectionViewSchema).optional(),
});
export const improvementDetailResultSchema = improvementDetailSchema.extend({
  resources: improvementResourcesSchema,
  research: researchViewSchema,
});
export type ImprovementResourcesView = z.infer<typeof improvementResourcesSchema>;
export type ImprovementListView = z.infer<typeof improvementListResultSchema>;
export type ImprovementDetailView = z.infer<typeof improvementDetailResultSchema>;
