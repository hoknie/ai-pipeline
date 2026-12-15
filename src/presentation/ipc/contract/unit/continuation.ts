import { z } from 'zod';

const limit = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** Only authenticated run creation accepts this policy, never worker mutation or refresh. */
export const implementationContinuationSchema = z
  .strictObject({
    v: z.literal(1),
    automatic: z.boolean(),
    attemptTimeoutMs: limit,
    maxContinuations: limit,
    minAttemptMs: limit.positive(),
    unitWallMs: limit,
    unitTokens: limit,
    stepWallMs: limit,
    stepAgentMs: limit,
    stepTokens: limit,
  })
  .refine((value) => value.minAttemptMs <= value.attemptTimeoutMs, {
    path: ['minAttemptMs'],
    message: 'must be no greater than attemptTimeoutMs',
  });
