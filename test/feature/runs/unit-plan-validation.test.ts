import { describe, expect, it } from 'vitest';
import { createRun } from '../../../src/feature/runs/types/index.ts';
import { validatePlanRevision } from '../../../src/feature/runs/types/unit-plan/validate.ts';
import { unitPlanInput } from '../../../src/feature/runs/types/unit-plan/input.ts';
import { unitDescriptor } from '../../../src/feature/runs/types/unit-plan/current.ts';
import {
  acceptPlanReport,
  installPlan,
} from '../../../src/feature/runs/machine/unit-plan/revision.ts';
import type { PlanRevision } from '../../../src/feature/runs/types/unit-plan/model.ts';
import {
  planRevisionSchema,
  unitPlanPolicySchema,
} from '../../../src/presentation/ipc/contract/unit/plan.ts';
import { reportParamsSchema } from '../../../src/presentation/ipc/contract/groups.ts';
import { checkRequestSchema } from '../../../src/presentation/ipc/contract/checks/checks.ts';
import { context, input, planned, revision } from './unit-plan.helpers.ts';

function fixture() {
  const state = createRun(input());
  const group = state.groups[0]!;
  const frozen = state.run.verificationPolicy!.pipelines.feature!.review!;
  const plan = revision(state);
  const validate = (value: PlanRevision = plan) =>
    validatePlanRevision(
      value,
      undefined,
      plan.sourceRef,
      [plan.sourceRef],
      [],
      frozen.policy,
      frozen.requiredChecks,
    );
  return { state, group, frozen, plan, validate };
}

describe('frozen unit-plan verification requirements', () => {
  it('uses the effective group pipeline catalog for a split pipeline', () => {
    const f = planned();
    f.state.run.config.pipelines.push({
      ...structuredClone(f.state.run.config.pipelines[0]!),
      id: 'outer',
      steps: [],
      split: { specialist: 'plan', maxGroups: 3, additionalPrompt: null, pipeline: 'feature' },
    });
    f.state.run.pipeline = 'outer';
    const assignment = JSON.parse(unitPlanInput(f.state.run, f.group).split('\n')[3]!);
    expect(assignment.targetCheckIds).toEqual(['target']);
    expect(assignment.finalCheckIds).toEqual(['gate']);
    expect(() =>
      acceptPlanReport(context(f.state), f.group, f.attempt, {
        verdict: 'done',
        summary: 'Plan group pipeline',
        feedback: null,
        plan: f.plan,
      }),
    ).not.toThrow();
  });
  it('requires every required final ID, not only npm run check, and rejects optional finals', () => {
    const f = fixture();
    const gate = f.frozen.policy.checks.find((check) => check.id === 'gate')!;
    f.frozen.requiredChecks.push('npm run lint');
    f.frozen.policy.checks.push(
      { ...gate, id: 'lint', command: 'npm run lint' },
      { ...gate, id: 'optional', command: 'npm run optional' },
    );
    expect(() => f.validate()).toThrow(/missing required final/);
    f.plan.finalCheckIds.push('lint');
    expect(() => f.validate()).not.toThrow();
    f.plan.finalCheckIds.push('optional');
    expect(() => f.validate()).toThrow(/invalid final catalog/);
  });

  it('rejects creation with no target catalog entry', () => {
    const value = input();
    const review = value.config.pipelines[0]!.steps.find((step) => step.id === 'review')!.onReject!
      .review!;
    review.verification!.checks = review.verification!.checks.filter(
      (check) => check.scope === 'final',
    );
    expect(() => createRun(value)).toThrow(/target verification catalog entry/);
  });

  it('gives the planner frozen target IDs and only required frozen final IDs after config refresh', () => {
    const f = fixture();
    const gate = f.frozen.policy.checks.find((check) => check.id === 'gate')!;
    f.frozen.requiredChecks.push('npm run lint');
    f.frozen.policy.checks.push(
      { ...gate, id: 'lint', command: 'npm run lint' },
      { ...gate, id: 'optional', command: 'npm run optional' },
    );
    const review = f.state.run.config.pipelines[0]!.steps.find((step) => step.id === 'review')!
      .onReject!.review!;
    review.verification!.checks = [];
    review.requiredChecks = [];
    const snapshot = JSON.parse(unitPlanInput(f.state.run, f.group).split('\n')[3]!);
    expect(snapshot.targetCheckIds).toEqual(['target']);
    expect(snapshot.finalCheckIds).toEqual(['gate', 'lint']);
  });
});

describe('unit-plan identity boundaries', () => {
  it.each([
    'revision',
    'parentRevision',
    'unitId',
    'unitRevision',
    'dependsOn',
    'checkIds',
    'finalCheckIds',
  ] as const)('rejects oversized %s at the IPC and machine boundaries', (field) => {
    const f = fixture();
    const long = 'x'.repeat(201);
    if (field === 'revision' || field === 'parentRevision') f.plan[field] = long;
    else if (field === 'finalCheckIds') f.plan.finalCheckIds = [long];
    else if (field === 'unitId') f.plan.units[0]!.id = long;
    else if (field === 'unitRevision') f.plan.units[0]!.unitRevision = long;
    else f.plan.units[0]![field] = [long];
    expect(planRevisionSchema.safeParse(f.plan).success).toBe(false);
    expect(() => f.validate()).toThrow(/at most 200/);
  });

  it('caps the opt-in step ID at the IPC and creation boundaries', () => {
    const value = input({ unitPlan: { v: 1, stepId: 'x'.repeat(201) } });
    expect(unitPlanPolicySchema.safeParse(value.unitPlan).success).toBe(false);
    expect(() => createRun(value)).toThrow(/at most 200/);
  });

  it('accepts 200-character assignment identities and keeps inputRev short across scope changes', () => {
    const f = fixture();
    f.plan.revision = 'p'.repeat(200);
    f.plan.units[0]!.id = 'u'.repeat(200);
    f.plan.units[0]!.unitRevision = 'r'.repeat(200);
    f.plan.units[1]!.dependsOn = [f.plan.units[0]!.id];
    expect(planRevisionSchema.safeParse(f.plan).success).toBe(true);
    expect(() => f.validate()).not.toThrow();
    installPlan(f.group, f.plan);
    const descriptor = unitDescriptor(f.state, f.group)!;
    expect(descriptor.inputRev).toBe('unit-plan:v1:0:0:0');
    const scope = {
      runId: f.state.run.id,
      groupId: f.group.slug,
      stepId: descriptor.stepId,
      unitId: descriptor.unitId,
      planRevision: descriptor.planRevision,
      unitRevision: descriptor.unitRevision,
      inputRev: descriptor.inputRev,
      attemptSeq: 1,
      generation: null,
      admissionId: 'admission',
    };
    expect(
      reportParamsSchema.safeParse({
        token: 'token',
        verdict: 'done',
        summary: 'Done',
        singleUnit: scope,
      }).success,
    ).toBe(true);
    expect(checkRequestSchema.safeParse({ checkId: 'target', singleUnit: scope }).success).toBe(
      true,
    );
    const oversized = { ...scope, inputRev: 'x'.repeat(201) };
    expect(
      reportParamsSchema.safeParse({
        token: 'token',
        verdict: 'done',
        summary: 'Done',
        singleUnit: oversized,
      }).success,
    ).toBe(false);
    expect(checkRequestSchema.safeParse({ checkId: 'target', singleUnit: oversized }).success).toBe(
      false,
    );
    f.group.unitPlan!.cursor = 1;
    expect(unitDescriptor(f.state, f.group)!.inputRev).toBe('unit-plan:v1:0:1:0');
    installPlan(f.group, { ...f.plan, revision: 'p2', parentRevision: f.plan.revision });
    expect(unitDescriptor(f.state, f.group)!.inputRev).toBe('unit-plan:v1:1:0:0');
    const restored = structuredClone(f.state);
    expect(unitDescriptor(restored, restored.groups[0]!)!.inputRev).toBe('unit-plan:v1:1:0:0');
  });
});
