import { rejected } from '../../../../platform/errors/index.ts';
import {
  type Pipeline,
  type ResolvedConfig,
  type Split,
  type Step,
  type StepAgent,
  findPipeline,
  groupPipeline,
  managedReviewOf,
  managedRuntimeProblem,
  stepSpecialist,
} from '../../../swarm-config/types/index.ts';
import {
  allGroups,
  freshPending,
  reviewAssignment,
  specialistOfStep,
  type Group,
  type Run,
} from '../../types/index.ts';
import { managedCriteriaPrompt } from '../../types/unit-plan/template.ts';
import type { Ctx } from '../events.ts';
import { dropResume, restartStep } from '../restart/index.ts';
import { canLaunchPlanLeg, hasPlannerRoute, isPlanRecovery } from '../unit-plan/planner-route.ts';

/** What a variant sets in a step or in the split. */
interface Definition {
  specialist: string;
  additionalPrompt?: string | null;
  agent?: StepAgent;
}

function key(definition: Definition): string {
  const agent = definition.agent;
  return JSON.stringify([
    definition.specialist,
    definition.additionalPrompt ?? null,
    agent
      ? [agent.runtime, agent.model, agent.variant, agent.reasoningEffort, agent.runtimeChain]
      : null,
  ]);
}

function carry(target: Step | Split, from: Definition): void {
  target.specialist = from.specialist;
  target.additionalPrompt = from.additionalPrompt ?? null;
  if (from.agent) target.agent = { ...from.agent };
  else delete target.agent;
}

interface Plan {
  steps: { target: Step; from: Step; changed: boolean }[];
  split: { target: Split; from: Split; changed: boolean } | null;
}

function changedSince(run: Run, pipeline: string, detail: string): Error {
  return rejected(`pipeline \`${pipeline}\` changed since the run started: ${detail}`);
}

/** Matches the steps of the snapshot with the ones of the new configuration by id; changes nothing. */
function planVariant(run: Run, config: ResolvedConfig): Plan {
  const own = findPipeline(run.config, run.pipeline);
  const fresh = findPipeline(config, run.pipeline);
  if (!own || !fresh) throw changedSince(run, run.pipeline, 'the pipeline is gone');
  if (own.split && !fresh.split) throw changedSince(run, run.pipeline, 'the split is gone');
  let target: Pipeline;
  let freshTarget: Pipeline;
  try {
    target = groupPipeline(run.config, own);
    freshTarget = groupPipeline(config, fresh);
  } catch (error) {
    throw changedSince(run, run.pipeline, (error as Error).message);
  }
  const steps = target.steps.map((step) => {
    const from = freshTarget.steps.find((candidate) => candidate.id === step.id);
    if (!from) throw changedSince(run, run.pipeline, `step \`${step.id}\` is gone`);
    return { target: step, from, changed: key(step) !== key(from) };
  });
  let split: Plan['split'] = null;
  if (own.split && fresh.split) {
    split = {
      target: own.split,
      from: fresh.split,
      changed: key(own.split) !== key(fresh.split),
    };
  }
  return { steps, split };
}

/** Specialists and chains the new definitions refer to that the snapshot does not have yet. */
function addMissing(
  target: ResolvedConfig,
  config: ResolvedConfig,
  definitions: Definition[],
): void {
  for (const definition of definitions) {
    if (!target.specialists.some((item) => item.slug === definition.specialist)) {
      const found = config.specialists.find((item) => item.slug === definition.specialist);
      if (found) target.specialists.push(found);
    }
    const chain = stepSpecialist(target, definition)?.runtimeChain;
    if (chain != null && !target.chains.some((item) => item.slug === chain)) {
      const found = config.chains.find((item) => item.slug === chain);
      if (found) target.chains.push(found);
    }
  }
}

function bindPlannerCriteria(config: ResolvedConfig, plan: Plan, implementation: number): void {
  const writer = plan.steps[implementation]!.target;
  const reviewer = managedReviewOf(
    plan.steps.map(({ target }) => target),
    writer.id,
  );
  const recovery = reviewer?.onReject?.review?.recoveryStep;
  if (!writer.managedImplementation) return;
  const criteria = managedCriteriaPrompt(writer.managedImplementation);
  for (const [index, item] of plan.steps.entries()) {
    if (item.target === writer || item.target === reviewer) continue;
    if (
      item.target.id !== recovery &&
      !(index < implementation && stepSpecialist(config, item.from)?.permissions === 'read')
    )
      continue;
    const prompt = item.from.additionalPrompt;
    if (prompt !== criteria && !prompt?.endsWith(`\n\n${criteria}`)) {
      item.from = {
        ...item.from,
        additionalPrompt: [prompt, criteria].filter(Boolean).join('\n\n'),
      };
    }
    item.changed = key(item.target) !== key(item.from);
  }
}

/** An unchanged attempt that already submitted done cannot author a different report. */
function hasFuturePlanner(
  run: Run,
  plan: Plan,
  end: number,
  unavailable: Ctx['unavailableRuntimes'],
  group?: Group,
): boolean {
  const running = group?.attempts.find((attempt) => attempt.status === 'running');
  let position =
    running?.stepIndex ?? group?.pending?.stepIndex ?? group?.attempts.at(-1)?.stepIndex ?? 0;
  if (running?.report?.verdict === 'done' && !plan.steps[position]?.changed) {
    if (running.report.plan) return true;
    position += 1;
  }
  const issued = running && !plan.steps[running.stepIndex]?.changed ? running.stepIndex : undefined;
  return hasPlannerRoute(
    run,
    plan.steps.map(({ from }) => from),
    position,
    end,
    group,
    {
      issued,
      changed: new Set(plan.steps.flatMap((item, index) => (item.changed ? [index] : []))),
      unavailable,
    },
  );
}

/** An installed plan does not need a new planner unless a recovery is actually assigned. */
function canReplaceRecovery(
  run: Run,
  group: Group,
  plan: Plan,
  unavailable: Ctx['unavailableRuntimes'],
): boolean {
  const running = group.attempts.find((attempt) => attempt.status === 'running');
  const last = group.attempts.at(-1);
  const index = running?.stepIndex ?? group.pending?.stepIndex ?? last?.stepIndex;
  const item = index === undefined ? undefined : plan.steps[index];
  if (!item?.changed || index === undefined) return true;
  const review = running
    ? running.input.review
    : group.pending
      ? reviewAssignment(run, group, group.pending)
      : last?.input.review;
  if (
    !isPlanRecovery(
      run.unitPlan?.stepId,
      plan.steps.map(({ target }) => target),
      review,
    )
  )
    return true;
  const specialist = specialistOfStep(run, group, item.from);
  return (
    !!specialist &&
    canLaunchPlanLeg(run, specialist, item.from.id, freshPending(index), group, unavailable)
  );
}

function validateManagedVariant(m: Ctx, config: ResolvedConfig, plan: Plan): void {
  const { run } = m.state;
  const stepId = run.unitPlan?.stepId ?? run.singleUnit?.stepId;
  const implementation = plan.steps.findIndex(({ target }) => target.id === stepId);
  if (implementation < 0) return;

  const writer = plan.steps[implementation]!;
  const template = run.unitPlan && writer.target.managedImplementation;
  if (template || writer.changed) {
    const problem = managedRuntimeProblem(
      config,
      writer.from,
      run.provider,
      writer.changed ? m.unavailableRuntimes : undefined,
    );
    if (problem) throw rejected(`managed_implementation: ${problem}`);
  }
  if (!run.unitPlan) return;
  if (template) bindPlannerCriteria(config, plan, implementation);

  // The live review topology and policy stay frozen even if the new variant opts new runs out.
  // Check both the path to a first plan and any selected replanning replacement.
  const next = { ...run, config };
  const checkRecovery = m.state.groups.some(
    (group) =>
      group.status !== 'merged' &&
      group.unitPlan &&
      !canReplaceRecovery(next, group, plan, m.unavailableRuntimes),
  );
  if (checkRecovery)
    throw rejected('unitPlan: assigned recovery requires a compatible runtime route');
  const missingPlanner =
    m.state.groups.length === 0
      ? !hasFuturePlanner(next, plan, implementation, m.unavailableRuntimes)
      : m.state.groups.some(
          (group) =>
            group.status !== 'merged' &&
            !group.unitPlan &&
            !hasFuturePlanner(next, plan, implementation, m.unavailableRuntimes, group),
        );
  if (missingPlanner)
    throw rejected(
      `${template ? 'managed_implementation' : 'unitPlan'}: requires a preceding read-only planner with a compatible runtime route`,
    );
}

/** The executor of a step may have changed: no session of the old one is resumed. */
function restartGroup(m: Ctx, group: Group, changed: boolean[], from: string, to: string): void {
  const running = group.attempts.find((attempt) => attempt.status === 'running');
  if (running && changed[running.stepIndex]) {
    restartStep(m, group, running, { kind: 'variant', from, to });
  } else if (!running && group.pending && changed[group.pending.stepIndex]) {
    dropResume(group);
  }
}

/**
 * The run follows another variant of its pipeline. The steps, the skips and the passed steps stay;
 * a step whose specialist, executor or prompt changed starts again without the old session.
 */
export function setVariant(m: Ctx, variant: string, config: ResolvedConfig): void {
  const { run } = m.state;
  // a run with a failed or cancelled group can still be retried: it may change its variant first
  const retryable = allGroups(m.state).some(
    (group) => group.status === 'failed' || group.status === 'cancelled',
  );
  if (run.finishedAt !== null && !retryable) throw rejected(`run ${run.id} is finished`);
  if (variant === run.variant) return;
  const plan = planVariant(run, config);
  // Validate what the run will actually use: saved specialists/chains win over fresh definitions.
  const next = {
    ...run.config,
    specialists: [...run.config.specialists],
    chains: [...run.config.chains],
  };
  addMissing(next, config, [
    ...plan.steps.map((item) => item.from),
    ...(plan.split ? [plan.split.from] : []),
  ]);
  validateManagedVariant(m, next, plan);
  const from = run.variant;
  run.config.specialists = next.specialists;
  run.config.chains = next.chains;
  for (const item of plan.steps) carry(item.target, item.from);
  if (plan.split) carry(plan.split.target, plan.split.from);
  run.variant = variant;
  const stepsChanged = plan.steps.map((item) => item.changed);
  if (m.state.split && plan.split) {
    restartGroup(m, m.state.split, [plan.split.changed], from, variant);
  }
  for (const group of m.state.groups) restartGroup(m, group, stepsChanged, from, variant);
}
