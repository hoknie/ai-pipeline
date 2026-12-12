import { z } from 'zod';

const identity = z.string().trim().min(1).max(200);
const scopeIdentity = z.string().min(1).max(200);

/** Explicit author input, never inferred from another run policy. */
export const singleUnitDescriptorSchema = z.strictObject({
  v: z.literal(1),
  stepId: identity,
  unitId: identity,
  planRevision: identity,
  unitRevision: identity,
  inputRev: identity,
  budgetMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});

/** Non-secret assignment header; the daemon compares it to its saved owner. */
export const unitScopeSchema = z.strictObject({
  runId: scopeIdentity,
  groupId: scopeIdentity,
  stepId: scopeIdentity,
  unitId: scopeIdentity,
  planRevision: scopeIdentity,
  unitRevision: scopeIdentity,
  inputRev: scopeIdentity,
  attemptSeq: z.number().int().positive(),
  generation: z.number().int().nonnegative().nullable(),
  admissionId: scopeIdentity,
});

export const workerUnitFields = { singleUnit: unitScopeSchema.optional() };
