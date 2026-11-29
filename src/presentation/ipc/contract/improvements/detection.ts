import { z } from 'zod';

export const detectionViewSchema = z.strictObject({
  patternKey: z.string(),
  repository: z.string(),
  pipeline: z.string(),
  step: z.string(),
  reason: z.string(),
  status: z.string(),
  sourceRootIds: z.array(z.string()),
  evidenceRefs: z.array(z.string()),
  used: z.number().int().nonnegative(),
  required: z.number().int().min(2),
  cooldownUntil: z.number().finite(),
  analysisReason: z.string().optional(),
});
