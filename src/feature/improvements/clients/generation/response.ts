import { z } from 'zod';
import { invalid } from '../../../../platform/errors/index.ts';
import type { GenerationOutput } from '../../types/generation.ts';

// Local catalog identifiers only: never filesystem paths or remote references.
const skill = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_:-]*$/);
export const generationResponseSchema = z.strictObject({
  schemaVersion: z.literal(1),
  operation: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('additional_prompt'),
      text: z.string().trim().min(1).max(16_000),
    }),
    z.strictObject({
      kind: z.literal('skill_reference'),
      skill,
      replaces: skill.optional(),
    }),
  ]),
});

/** Accept parsed structured JSON only; malformed JSON/text is never repaired. */
export function parseGenerationResponse(value: unknown): GenerationOutput {
  const parsed = generationResponseSchema.safeParse(value);
  if (!parsed.success)
    throw invalid('improvements.generation.response', 'Invalid generation response structure');
  return parsed.data;
}
