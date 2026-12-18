import { z } from 'zod';

const limits = {
  v: z.literal(1),
  maxPerUnit: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  maxPerStep: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  returnPolicy: z.literal('after_repair'),
};

export const unitEscalationSchema = z.union([
  z
    .object({
      ...limits,
      candidates: z
        .array(z.string().min(1))
        .min(1)
        .refine((items) => new Set(items).size === items.length, 'duplicate candidate'),
    })
    .strict(),
  z.object({ ...limits, useReviewSpecialist: z.literal(true) }).strict(),
]);
