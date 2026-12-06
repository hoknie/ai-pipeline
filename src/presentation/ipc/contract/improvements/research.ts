import { z } from 'zod';

const identity = z.strictObject({ id: z.string(), digest: z.string() });
export const researchComparisonSchema = z.strictObject({
  status: z.string(),
  reason: z.string(),
  winner: z.string().nullable(),
  baseline: z.string(),
  candidate: z.string(),
  wins: z.number(),
  losses: z.number(),
  ties: z.number(),
  unknown: z.number(),
  pValue: z.number(),
  significant: z.boolean(),
  sameInput: z.boolean(),
  minimumPairs: z.number(),
  significanceLevel: z.number(),
  pairs: z.array(
    z.strictObject({
      repetition: z.number(),
      baselineRunId: z.string().nullable(),
      candidateRunId: z.string().nullable(),
      outcome: z.enum(['win', 'loss', 'tie', 'unknown']),
    }),
  ),
});
export const researchViewSchema = z.strictObject({
  evidence: z.array(z.string()),
  diff: z.string().nullable(),
  baseline: identity.nullable(),
  candidate: identity.nullable(),
  comparison: researchComparisonSchema.nullable(),
  actions: z.strictObject({
    pause: z.boolean(),
    cancel: z.boolean(),
    accept: z.boolean(),
    reject: z.boolean(),
    reason: z.string().nullable(),
  }),
});
export type ResearchComparisonView = z.infer<typeof researchComparisonSchema>;
