import { z } from 'zod';

export const progressObservationsSchema = z.object({ v: z.literal(1) }).strict();
export const implementationProgressSchema = z
  .object({ v: z.literal(1), mode: z.enum(['off', 'observe', 'enforce']) })
  .strict();
