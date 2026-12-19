import { rejected } from '../../../../platform/errors/index.ts';
import {
  groupPipeline,
  managedReviewOf,
  type ResolvedConfig,
} from '../../../swarm-config/types/index.ts';
import type { ImplementationContinuation } from '../unit/continuation.ts';
import { checkedSingleUnit } from '../unit/validate.ts';
import type { PlanRevision, UnitPlanPolicy } from './model.ts';
import type { VerificationPolicyV1 } from '../../../swarm-config/types/index.ts';

function identity(value: string, path: string): void {
  if (typeof value !== 'string' || !value.trim() || value.length > 200)
    throw rejected(`unitPlan.${path}: must be a nonempty string of at most 200 characters`);
}

export function checkedUnitPlan(
  value: UnitPlanPolicy | null | undefined,
  config: ResolvedConfig,
  pipelineId: string,
  continuation: ImplementationContinuation | null | undefined,
  singleUnit: unknown,
): UnitPlanPolicy | null {
  if (value == null) return null;
  if (singleUnit != null) throw rejected('unitPlan and singleUnit are mutually exclusive');
  if (value.v !== 1) throw rejected('unitPlan.v must be 1');
  if (Object.keys(value).some((key) => !['v', 'stepId'].includes(key)))
    throw rejected('unitPlan contains unknown fields');
  checkedSingleUnit(
    {
      v: 1,
      stepId: value.stepId,
      unitId: 'validation',
      planRevision: 'validation',
      unitRevision: 'validation',
      inputRev: 'validation',
      budgetMs: 0,
    },
    config,
    pipelineId,
  );
  const pipeline = config.pipelines.find((p) => p.id === pipelineId)!;
  const steps = groupPipeline(config, pipeline).steps;
  const index = steps.findIndex((step) => step.id === value.stepId);
  if (
    !steps
      .slice(0, index)
      .some(
        (step) =>
          config.specialists.find((s) => s.slug === step.specialist)?.permissions === 'read',
      )
  )
    throw rejected('unitPlan.stepId requires a preceding read-only planner');
  const review = managedReviewOf(steps, value.stepId)?.onReject?.review;
  if (!continuation || pipeline.continuationEnvelope?.version !== 1 || !review?.verification)
    throw rejected(
      'unitPlan requires implementationContinuation, continuationEnvelope and verification',
    );
  if (!review.verification.checks.some((check) => check.scope === 'target'))
    throw rejected('unitPlan requires a target verification catalog entry');
  if (
    !review.requiredChecks.includes('npm run check') ||
    !review.verification.checks.some(
      (check) => check.command === 'npm run check' && check.scope === 'final',
    )
  )
    throw rejected('unitPlan requires the final npm run check catalog entry');
  return structuredClone(value);
}

/** Structural validity is not semantic completeness; ordinary review remains mandatory. */
export function validatePlanRevision(
  plan: PlanRevision,
  parent: PlanRevision | undefined,
  sourceRef: string,
  requirements: readonly string[],
  findings: readonly string[],
  policy: VerificationPolicyV1,
  requiredChecks: readonly string[],
): void {
  const fail = (path: string, reason: string): never => {
    throw rejected(`unitPlan.${path}: ${reason}`);
  };
  if (plan.v !== 1) fail('v', 'must be 1');
  identity(plan.revision, 'revision');
  if (plan.parentRevision !== null) identity(plan.parentRevision, 'parentRevision');
  if (!plan.revision?.trim() || plan.revision === parent?.revision)
    fail('revision', 'must be new and nonempty');
  if (plan.parentRevision !== (parent?.revision ?? null)) fail('parentRevision', 'stale parent');
  if (plan.sourceRef !== sourceRef) fail('sourceRef', 'foreign source');
  if (!plan.units?.length) fail('units', 'must not be empty');
  const seen = new Set<string>();
  const covered = new Set<string>();
  for (const [index, unit] of plan.units.entries()) {
    const path = `units[${index}]`;
    identity(unit.id, `${path}.id`);
    identity(unit.unitRevision, `${path}.unitRevision`);
    for (const key of ['dependsOn', 'checkIds'] as const)
      for (const id of unit[key]) identity(id, `${path}.${key}`);
    if (!unit.id?.trim() || seen.has(unit.id)) fail(`${path}.id`, 'empty or duplicate ID');
    if (!unit.goal?.trim() || !unit.unitRevision?.trim())
      fail(path, 'goal and unitRevision are required');
    for (const key of ['scope', 'criteria', 'checkIds'] as const)
      if (
        !unit[key]?.length ||
        unit[key].some((v) => !v.trim()) ||
        new Set(unit[key]).size !== unit[key].length
      )
        fail(`${path}.${key}`, 'must be nonempty and unique');
    for (const dependency of unit.dependsOn)
      if (!seen.has(dependency)) fail(`${path}.dependsOn`, 'unknown, forward or cyclic dependency');
    if (!unit.requirementRefs.length && !unit.findingRefs.length) fail(path, 'empty coverage');
    for (const [refs, allowed, field] of [
      [unit.requirementRefs, requirements, 'requirementRefs'],
      [unit.findingRefs, findings, 'findingRefs'],
    ] as const)
      for (const ref of refs) {
        if (!allowed.includes(ref)) fail(`${path}.${field}`, 'foreign or unknown reference');
        covered.add(ref);
      }
    for (const id of unit.checkIds)
      if (!policy.checks.some((c) => c.id === id && c.scope === 'target'))
        fail(`${path}.checkIds`, 'unknown target check');
    const old = parent?.units.find((u) => u.id === unit.id);
    if (
      old &&
      old.unitRevision === unit.unitRevision &&
      JSON.stringify(old) !== JSON.stringify(unit)
    )
      fail(`${path}.unitRevision`, 'changed unit requires a new revision');
    seen.add(unit.id);
  }
  for (const ref of [...requirements, ...findings])
    if (!covered.has(ref)) fail('units', `uncovered obligation ${ref}`);
  for (const old of parent?.units ?? [])
    if (!seen.has(old.id)) fail('units', `missing stable unit ${old.id}`);
  for (const id of plan.finalCheckIds) identity(id, 'finalCheckIds');
  const final = policy.checks.filter(
    (c) => c.scope === 'final' && requiredChecks.includes(c.command),
  );
  if (
    !plan.finalCheckIds.length ||
    new Set(plan.finalCheckIds).size !== plan.finalCheckIds.length ||
    plan.finalCheckIds.some((id) => !final.some((c) => c.id === id))
  )
    fail('finalCheckIds', 'invalid final catalog IDs');
  if (!final.every((c) => plan.finalCheckIds.includes(c.id)))
    fail('finalCheckIds', 'missing required final catalog IDs');
}
