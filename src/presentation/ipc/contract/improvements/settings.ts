import { z } from 'zod';
import { IMPROVEMENT_MODES, RUNTIMES } from '../../../../feature/swarm-config/types/index.ts';
import { improvementQuotaSchema } from './quotas.ts';

export type { ImprovementSettingsView } from '../../../../feature/swarm-config/types/index.ts';

const counter = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const duration = z.number().finite().positive();
const text = z.string().trim().min(1);
const budgetShape = {
  cost: z.number().finite().nonnegative(),
  tokens: counter,
  per_attempt_cost: z.number().finite().nonnegative(),
  per_attempt_tokens: counter,
  attempts: counter.min(1),
  timeout: duration,
  concurrency: counter,
};
const probeShape = {
  per_root: counter,
  per_experiment: counter,
  per_window: counter,
  concurrency: counter,
};

export const improvementPatchSchema = z.strictObject({
  mode: z.enum(IMPROVEMENT_MODES).optional(),
  projects: z.array(text).optional(),
  pipelines: z.array(text).optional(),
  changes: z.array(z.enum(['additional_prompt', 'skill_reference'])).optional(),
  history_window: duration.optional(),
  min_roots: counter.min(2).optional(),
  analysis_period: duration.optional(),
  cooldown: duration.optional(),
  agent: z.enum(RUNTIMES).optional(),
  provider: text.optional(),
  model: text.optional(),
  analysis: z.strictObject(budgetShape).partial().optional(),
  generation: z.strictObject(budgetShape).partial().optional(),
  probes: z.strictObject(probeShape).partial().optional(),
});

export const improvementSettingsGetSchema = z.discriminatedUnion('scope', [
  z.strictObject({ scope: z.literal('global') }),
  z.strictObject({ scope: z.literal('project'), repository: text, pipeline: text.optional() }),
]);
const resetPath = z.string().refine((path) => {
  const [key, nested, extra] = path.split('.');
  if (extra !== undefined) return false;
  if (nested === undefined)
    return (
      Object.hasOwn(improvementPatchSchema.shape, key!) &&
      !['analysis', 'generation', 'probes'].includes(key!)
    );
  if (key === 'analysis' || key === 'generation') return Object.hasOwn(budgetShape, nested);
  return key === 'probes' && Object.hasOwn(probeShape, nested);
}, 'must be an allowed policy leaf');
export const improvementSettingsSetSchema = z.discriminatedUnion('scope', [
  z.strictObject({
    scope: z.literal('global'),
    patch: improvementPatchSchema,
    expectedRevision: text,
    reset: z.array(resetPath).max(100).optional(),
  }),
  z.strictObject({
    scope: z.literal('project'),
    repository: text,
    patch: improvementPatchSchema,
    expectedRevision: text,
    reset: z.array(resetPath).max(100).optional(),
  }),
]);

const origins = z.record(z.string(), z.array(z.enum(['default', 'global', 'project'])));
const policyReason = z.strictObject({
  code: text,
  message: z.string().optional(),
  scope: z.enum(['global', 'project', 'pipeline']).optional(),
  field: z.string().optional(),
});
export const improvementPolicySchema = z.strictObject({
  mode: z.enum(IMPROVEMENT_MODES),
  scope: z.discriminatedUnion('level', [
    z.strictObject({ level: z.literal('global') }),
    z.strictObject({ level: z.literal('project'), repository: text, pipeline: text.optional() }),
  ]),
  limits: z.strictObject({
    analysis: z.strictObject(budgetShape),
    generation: z.strictObject(budgetShape),
    probes: z.strictObject(probeShape),
  }),
  history_window: duration,
  min_roots: counter.min(2),
  analysis_period: duration,
  cooldown: duration,
  agent: z.enum(RUNTIMES).nullable(),
  provider: text.nullable(),
  model: text.nullable(),
  projects: z.array(text),
  pipelines: z.array(text),
  changes: z.array(z.enum(['additional_prompt', 'skill_reference'])),
  origins,
  unavailableReason: policyReason.nullable(),
  revision: z.string(),
});
export const improvementSettingsViewSchema = z.strictObject({
  quotas: z.array(improvementQuotaSchema).optional(),
  raw: improvementPatchSchema,
  global: improvementPatchSchema,
  project: improvementPatchSchema,
  effective: improvementPolicySchema,
  revision: z.string(),
  origins,
  reason: policyReason.nullable(),
});

export type ImprovementSettingsGetParams = z.infer<typeof improvementSettingsGetSchema>;
export type ImprovementSettingsSetParams = z.infer<typeof improvementSettingsSetSchema>;

export const improvementSettingsResultSchema = z.union([
  z.strictObject({ ok: z.literal(true), revision: z.string().nullable(), file: z.string() }),
  z.strictObject({ ok: z.literal(false), reason: z.literal('conflict'), message: z.string() }),
  z.strictObject({
    ok: z.literal(false),
    reason: z.literal('invalid'),
    errors: z.array(
      z.strictObject({
        file: z.string().optional(),
        path: z.string(),
        message: z.string(),
      }),
    ),
  }),
]);
