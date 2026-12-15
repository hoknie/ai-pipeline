import { createHash } from 'node:crypto';
import { z } from 'zod';

const identifier = z.string().regex(/^[a-zA-Z0-9_.:-]{1,120}$/);
const diagnostic = z
  .object({
    parser: z.literal('aip-check-v1'),
    checkId: identifier,
    testId: identifier,
    causeClass: identifier,
    causeCode: identifier,
    path: z.string().optional(),
    timestamp: z.string().optional(),
  })
  .strict();

/** Unknown/ambiguous stderr is NOT hashed. Only a complete versioned structural key. */
export function checkErrorFingerprint(value: unknown, expectedCheckId?: string): string | null {
  const parsed = diagnostic.safeParse(value);
  if (!parsed.success) return null;
  if (expectedCheckId !== undefined && parsed.data.checkId !== expectedCheckId) return null;
  const { parser, checkId, testId, causeClass, causeCode } = parsed.data;
  return createHash('sha256')
    .update(JSON.stringify([parser, checkId, testId, causeClass, causeCode]))
    .digest('hex');
}
