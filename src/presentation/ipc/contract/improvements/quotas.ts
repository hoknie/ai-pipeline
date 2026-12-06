import { z } from 'zod';
export const improvementQuotaSchema = z.strictObject({
  stage: z.enum(['analysis', 'generation', 'probes']),
  scope: z.enum(['global', 'project']),
  unit: z.enum(['cost', 'tokens', 'slots', 'runs']),
  window: z.enum(['24h', 'active']),
  limit: z.number().nonnegative(),
  reserved: z.number().nonnegative().nullable(),
  measured: z.number().nonnegative().nullable(),
  remaining: z.number().nonnegative().nullable(),
  nextAt: z.number().nullable(),
  reason: z.string().nullable(),
});
