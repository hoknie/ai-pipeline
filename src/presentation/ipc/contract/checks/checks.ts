import { z } from 'zod';
import { workerUnitFields } from '../unit/schemas.ts';
import {
  CHECK_RERUN_REASON_LIMIT,
  VERIFICATION_LOG_PAGE_MAX,
} from '../../../../feature/runs/types/index.ts';
import { REVIEW_ID_LIMIT } from '../../../../feature/agents/types/index.ts';

const id = z.string().trim().min(1).max(REVIEW_ID_LIMIT);

/** Worker-controlled fields only. Execution context always comes from the daemon. */
export const checkRequestSchema = z.strictObject({
  ...workerUnitFields,
  checkId: id,
  rerun: z
    .strictObject({
      previousId: id,
      reason: z.string().trim().min(1).max(CHECK_RERUN_REASON_LIMIT),
    })
    .optional(),
});
export const checkStatusSchema = z.strictObject({ receiptId: id });
export const checkReadOutputSchema = z.strictObject({
  receiptId: id,
  stream: z.enum(['stdout', 'stderr']),
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  limit: z.number().int().min(1).max(VERIFICATION_LOG_PAGE_MAX),
});

const token = z.string().min(1);
export const checksRequests = [
  z.object({
    method: z.literal('worker_check_request'),
    params: checkRequestSchema.extend({ token }),
  }),
  z.object({
    method: z.literal('worker_check_status'),
    params: checkStatusSchema.extend({ token }),
  }),
  z.object({
    method: z.literal('worker_check_read_output'),
    params: checkReadOutputSchema.extend({ token }),
  }),
] as const;
