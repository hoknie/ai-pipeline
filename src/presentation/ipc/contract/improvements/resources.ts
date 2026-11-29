import { z } from 'zod';
import { improvementDetailSchema, improvementPageSchema, improvementStateSchema } from './state.ts';
import { detectionViewSchema } from './detection.ts';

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
  reservations: z.array(reservationSchema),
  usage: z.strictObject({ analysis: usageSchema, generation: usageSchema }),
});
export const improvementListResultSchema = improvementPageSchema.extend({
  items: z.array(improvementStateSchema.extend({ resources: improvementResourcesSchema })),
  detection: z.array(detectionViewSchema).optional(),
});
export const improvementDetailResultSchema = improvementDetailSchema.extend({
  resources: improvementResourcesSchema,
});
export type ImprovementResourcesView = z.infer<typeof improvementResourcesSchema>;
export type ImprovementListView = z.infer<typeof improvementListResultSchema>;
export type ImprovementDetailView = z.infer<typeof improvementDetailResultSchema>;
