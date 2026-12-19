import { z } from 'zod';
import { VERIFICATION_LOG_PAGE_MAX } from '../../../../feature/runs/types/index.ts';

const ref = z.string().trim().min(1).max(200);
export const managedScopeSchema = z.strictObject({ runId: ref, group: ref, step: ref });
export const checkOutputParams = managedScopeSchema.extend({
  attempt: z.number().int().positive(),
  receiptId: ref,
  stream: z.enum(['stdout', 'stderr']),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().min(1).max(VERIFICATION_LOG_PAGE_MAX),
});

export const operatorBase = managedScopeSchema.extend({
  expectedRevision: z.number().int().nonnegative(),
  key: ref,
});

export const operatorParams = z.discriminatedUnion('action', [
  operatorBase.extend({ action: z.enum(['pause', 'continue', 'cancel']) }),
  operatorBase.extend({
    action: z.literal('rerun'),
    previousReceipt: ref,
    reason: z.string().trim().min(1).max(1000),
  }),
  operatorBase.extend({
    action: z.literal('strategy'),
    reason: z.string().trim().min(1).max(1000),
    parentRevision: ref,
  }),
]);
