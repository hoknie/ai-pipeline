import { z } from 'zod';
import {
  REPAIR_AXES,
  REVIEW_ID_LIMIT,
  REVIEW_ITEMS_LIMIT,
  REVIEW_ORIGINS,
  REVIEW_SEVERITIES,
  REVIEW_TEXT_LIMIT,
} from '../../../../feature/agents/types/index.ts';

const text = z
  .string()
  .min(1)
  .max(REVIEW_TEXT_LIMIT)
  .refine((value) => value.trim() !== '', 'must not be blank');
const id = z
  .string()
  .min(1)
  .max(REVIEW_ID_LIMIT)
  .refine((value) => value.trim() !== '', 'must not be blank');
const finding = z.object({
  id,
  cause: id.optional(),
  justification: z
    .object({ requirement: text, impact: text, baseline: text, control: text })
    .strict()
    .optional(),
  relatedTo: id.optional(),
  severity: z.enum(REVIEW_SEVERITIES),
  file: text,
  scenario: text,
  expected: text,
  evidence: text,
  origin: z.enum(REVIEW_ORIGINS),
  reason: text,
});

export const reviewReportSchema = z.object({
  matrix: z
    .array(
      z
        .object({
          id,
          invariant: text,
          normal: text,
          negative: text,
          transition: text,
          recovery: text,
        })
        .strict(),
    )
    .min(1)
    .max(8)
    .optional(),
  familyChecks: z
    .array(z.object({ id, evidence: text }).strict())
    .max(REVIEW_ITEMS_LIMIT)
    .optional(),
  boundaries: z
    .array(z.object({ id, evidence: text }))
    .max(8)
    .optional(),
  finalCheck: z
    .object({ evidence: text, result: z.enum(['approve', 'reject']).optional() })
    .strict()
    .optional(),
  findings: z.array(finding).max(REVIEW_ITEMS_LIMIT),
  coverage: z
    .array(z.object({ id, evidence: text }))
    .max(REVIEW_ITEMS_LIMIT)
    .optional(),
  resolved: z.array(z.object({ id, evidence: text })).max(REVIEW_ITEMS_LIMIT),
});
// The same wire payload may cross MCP and IPC. Only the attempt can resolve omitted fields.
const inherited = text.or(z.literal('')).default('');
export const implementationReportSchema = z.object({
  files: z.array(text).max(REVIEW_ITEMS_LIMIT),
  risks: z
    .array(z.object({ id, scenario: inherited, expected: inherited, evidence: text }))
    .max(REVIEW_ITEMS_LIMIT)
    .optional(),
  resolutions: z
    .array(
      z.object({
        id,
        change: text,
        tests: text,
        proof: z
          .object({
            before: text,
            neighbor: text,
            matrix: z
              .record(
                z.enum(REPAIR_AXES),
                z
                  .object({ test: text, before: text, after: text, check: text.optional() })
                  .strict(),
              )
              .optional(),
            check: text.optional(),
            staticReason: text.optional(),
          })
          .strict()
          .optional(),
      }),
    )
    .max(REVIEW_ITEMS_LIMIT),
  checks: z
    .array(
      z.union([
        z.object({ receiptId: id }).strict(),
        z.object({
          command: text,
          result: z.enum(['passed', 'failed']),
          evidence: text,
          receiptId: z.never().optional(),
        }),
      ]),
    )
    .max(REVIEW_ITEMS_LIMIT),
});
export const strategyReportSchema = z.object({
  changes: z
    .array(z.object({ cause: id, failed: text, replacement: text, test: text }).strict())
    .max(REVIEW_ITEMS_LIMIT)
    .optional(),
  summary: text,
  slices: z
    .array(z.object({ title: text, acceptance: text }))
    .min(1)
    .max(REVIEW_ITEMS_LIMIT),
});
