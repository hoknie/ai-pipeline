import { rejected } from '../../../../platform/errors/index.ts';
import {
  findPipeline,
  findSpecialist,
  groupPipeline,
  managedReviewOf,
  managedRuntimeProblem,
  templateProblem,
  type ManagedImplementationTemplate,
  type OnReject,
  type ResolvedConfig,
  type Step,
} from '../../../swarm-config/types/index.ts';
import { captureUnitPolicies, type UnitPolicyInput } from '../unit/snapshot.ts';

/** Only the managed policy, not mutable project configuration, crosses the queue boundary. */
export interface ManagedImplementationSnapshot {
  v: 1;
  pipeline: string;
  groupPipeline: string;
  variant: string;
  step: string;
  reviewer: string;
  onReject: OnReject;
  template: ManagedImplementationTemplate;
}

type Creation = UnitPolicyInput & { pipeline: string; provider?: string | null | undefined };

function explicitPolicy(input: UnitPolicyInput): boolean {
  return (
    input.singleUnit !== undefined ||
    input.unitPlan !== undefined ||
    input.implementationContinuation !== undefined ||
    input.progressObservations !== undefined ||
    input.implementationProgress !== undefined ||
    input.unitEscalation !== undefined
  );
}

export function captureManagedImplementation(
  input: Creation,
  applied: ResolvedConfig,
  effective: ResolvedConfig,
  variant: string,
): ManagedImplementationSnapshot | undefined {
  const pipeline = findPipeline(applied, input.pipeline);
  if (!pipeline) return;
  const target = groupPipeline(applied, pipeline);
  const enabled = target.steps.filter((step) => step.managedImplementation);
  if (!enabled.length) return;
  if (enabled.length !== 1) throw rejected('managed_implementation: multiple enabled steps');
  if (explicitPolicy(input))
    throw rejected('managed_implementation: conflicts with explicit run policy');
  const step = enabled[0]!;
  const template = step.managedImplementation!;
  if (!template) return;
  const issue = templateProblem(applied, target, step, template);
  if (issue)
    throw rejected(
      `managed_implementation${issue.field ? `.${issue.field}` : ''}: ${issue.message}`,
    );
  const reviewer = managedReviewOf(target.steps, step.id)!;
  const snapshot: ManagedImplementationSnapshot = structuredClone({
    v: 1,
    pipeline: pipeline.id,
    groupPipeline: target.id,
    variant,
    step: step.id,
    reviewer: reviewer.id,
    onReject: reviewer.onReject!,
    template,
  });
  const verification = snapshot.onReject.review!.verification!;
  verification.checks = verification.checks.filter(
    (check) => check.scope === 'final' || template.targetChecks.includes(check.id),
  );
  const restored = restoreManagedImplementation(input, effective, snapshot, variant);
  captureUnitPolicies({ pipeline: input.pipeline, ...restored.policy }, restored.config);
  return snapshot;
}

function templatePolicy(snapshot: ManagedImplementationSnapshot): UnitPolicyInput {
  const { limits, escalation } = snapshot.template;
  return {
    unitPlan: { v: 1, stepId: snapshot.step },
    implementationContinuation: { v: 1, automatic: true, ...limits },
    progressObservations: { v: 1 },
    implementationProgress: { v: 1, mode: escalation ? 'enforce' : 'observe' },
    ...(escalation
      ? { unitEscalation: { v: 1, returnPolicy: 'after_repair', ...escalation } }
      : {}),
  };
}

/** Rebind the immutable policy only to the original effective review cycle after queue reload. */
export function restoreManagedImplementation(
  input: Creation,
  config: ResolvedConfig,
  snapshot: ManagedImplementationSnapshot,
  variant: string,
) {
  if (
    snapshot.v !== 1 ||
    snapshot.pipeline !== input.pipeline ||
    snapshot.variant !== variant ||
    explicitPolicy(input)
  )
    throw rejected('managed_implementation: queued policy does not match the run request');
  const pipeline = findPipeline(config, input.pipeline);
  const target = pipeline && groupPipeline(config, pipeline);
  const writer = target?.steps.find((step) => step.id === snapshot.step);
  const reviewer = target?.steps.find((step) => step.id === snapshot.reviewer);
  if (
    !writer ||
    target?.id !== snapshot.groupPipeline ||
    !reviewer ||
    managedReviewOf(target.steps, writer.id) !== reviewer
  )
    throw rejected(
      'managed_implementation: queued implementation or reviewer is missing or changed',
    );
  const recovery = snapshot.onReject.review?.recoveryStep;
  if (
    reviewer.onReject?.review?.recoveryStep !== recovery ||
    (recovery != null && !target.steps.some((step) => step.id === recovery))
  )
    throw rejected('managed_implementation: queued recovery step is missing or changed');
  const issue = templateProblem(
    config,
    {
      ...target,
      steps: target.steps.map((step) =>
        step === reviewer ? { ...step, onReject: snapshot.onReject } : step,
      ),
    },
    writer,
    snapshot.template,
  );
  if (issue) throw rejected(`managed_implementation: ${issue.message}`);
  const route = managedRuntimeProblem(config, writer, input.provider ?? null);
  if (route) throw rejected(`managed_implementation: ${route}`);
  const steps = withCriteria(config, target.steps, writer, reviewer, snapshot);
  return {
    config: {
      ...config,
      pipelines: config.pipelines.map((candidate) => ({
        ...candidate,
        ...(candidate.id === snapshot.pipeline
          ? { continuationEnvelope: { version: 1 as const } }
          : {}),
        ...(candidate.id === snapshot.groupPipeline ? { steps } : {}),
      })),
    },
    policy: templatePolicy(snapshot),
  };
}

export function managedCriteriaPrompt(template: ManagedImplementationTemplate): string {
  return [
    'Managed implementation planning criteria:',
    ...template.criteria.map((text) => `- ${text}`),
  ].join('\n');
}

function withCriteria(
  config: ResolvedConfig,
  steps: Step[],
  writer: Step,
  reviewer: Step,
  snapshot: ManagedImplementationSnapshot,
) {
  const implementation = steps.indexOf(writer);
  const recovery = snapshot.onReject.review?.recoveryStep;
  const criteria = managedCriteriaPrompt(snapshot.template);
  return steps.map((step, index) => {
    if (step === reviewer) return { ...step, onReject: snapshot.onReject };
    if (step === writer) return { ...step, managedImplementation: snapshot.template };
    const readOnly = findSpecialist(config, step.specialist)?.permissions === 'read';
    if (step.id !== recovery && !(index < implementation && readOnly)) return step;
    return {
      ...step,
      additionalPrompt: [step.additionalPrompt, criteria].filter(Boolean).join('\n\n'),
    };
  });
}
