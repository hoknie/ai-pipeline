import { z } from 'zod';
const text = z.string().trim().min(1).max(2000);
const identity = z.string().trim().min(1).max(200);
const identities = z.array(identity).max(100);
const refs = z.array(text).max(100);
export const unitPlanPolicySchema = z.strictObject({ v: z.literal(1), stepId: identity });
export const planRevisionSchema = z.strictObject({
  v: z.literal(1),
  revision: identity,
  parentRevision: identity.nullable(),
  sourceRef: text,
  units: z
    .array(
      z.strictObject({
        id: identity,
        unitRevision: identity,
        goal: text,
        scope: refs.min(1),
        criteria: refs.min(1),
        requirementRefs: refs,
        findingRefs: refs,
        dependsOn: identities,
        checkIds: identities.min(1),
      }),
    )
    .min(1)
    .max(50),
  finalCheckIds: identities.min(1),
});
