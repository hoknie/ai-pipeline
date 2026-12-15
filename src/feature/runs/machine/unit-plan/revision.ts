import { rejected } from '../../../../platform/errors/index.ts';
import {
  freshPending,
  stepsOf,
  specialistOfStep,
  openFindings,
  runPipeline,
  type Attempt,
  type Group,
  type Report,
} from '../../types/index.ts';
import { resolveVerificationReport } from '../../types/verification/reports.ts';
import { finishStep } from '../review/completion.ts';
import { planSourceRef, type PlanRevision } from '../../types/unit-plan/model.ts';
import { validatePlanRevision } from '../../types/unit-plan/validate.ts';
import type { Ctx } from '../events.ts';
import { chargeFinalReservation, finalBudgetSpent } from './final-budget.ts';
import { validateImplementationResolutions } from '../../types/review/reports.ts';
import { groupPipeline } from '../../../swarm-config/types/index.ts';

/** Only the configured read-only planning step or normal strategy recovery may propose a plan. */
export function acceptPlanReport(m: Ctx, group: Group, attempt: Attempt, report: Report): void {
  const opt = m.state.run.unitPlan;
  const steps = stepsOf(m.state.run, group);
  const recovery = attempt.input.review?.role === 'recovery';
  const planRecovery =
    recovery &&
    steps.some(
      (step) =>
        step.id === attempt.input.review?.reviewerStep && step.onReject?.goto === opt?.stepId,
    );
  if (!report.plan) {
    if (opt && report.verdict === 'done') {
      const implementation = steps.findIndex((s) => s.id === opt.stepId);
      const readOnly = (s: (typeof steps)[number]) =>
        specialistOfStep(m.state.run, group, s)?.permissions === 'read';
      if (
        planRecovery ||
        (!recovery &&
          !group.unitPlan &&
          attempt.stepIndex < implementation &&
          readOnly(steps[attempt.stepIndex]!) &&
          !steps.slice(attempt.stepIndex + 1, implementation).some(readOnly))
      )
        throw rejected(
          'unitPlan requires a structured plan revision before this planner can finish',
        );
    }
    return;
  }
  if (!opt || !m.state.groups.includes(group))
    throw rejected('unitPlan is not enabled for this group');
  const implementation = steps.findIndex((step) => step.id === opt.stepId);
  const specialist = specialistOfStep(m.state.run, group, steps[attempt.stepIndex]!);
  if (
    report.verdict !== 'done' ||
    !(
      planRecovery ||
      (!recovery &&
        !group.unitPlan &&
        attempt.stepIndex < implementation &&
        specialist?.permissions === 'read')
    )
  )
    throw rejected('unitPlan author is not the planner or strategy recovery');
  if (
    group.singleUnit?.admissions.some(
      (a) =>
        !a.exited &&
        !(
          m.state.run.implementationProgress?.mode === 'enforce' &&
          recovery &&
          a.attemptSeq === attempt.seq &&
          !a.revoked
        ),
    )
  )
    throw rejected('unitPlan writer exit is unknown');
  if (group.unitPlan?.history.some((h) => h.revision.revision === report.plan!.revision))
    throw rejected('unitPlan.revision already used');
  const reviewer = steps.find((step) => step.onReject?.goto === opt.stepId);
  const pipeline = groupPipeline(m.state.run.config, runPipeline(m.state.run));
  const frozen = reviewer && m.state.run.verificationPolicy?.pipelines[pipeline.id]?.[reviewer.id];
  if (!frozen) throw rejected('unitPlan requires the frozen verification catalog');
  const source = planSourceRef(m.state.run.id, group.slug);
  const findings = attempt.input.review?.findings.map((f) => f.id) ?? [];
  validatePlanRevision(
    report.plan,
    group.unitPlan?.revision,
    source,
    [source],
    findings,
    frozen.policy,
    frozen.requiredChecks,
  );
}

/** Called after the planning attempt exits, never from its uncommitted suggestion. */
export function installPlan(group: Group, plan: PlanRevision): void {
  const previous = group.unitPlan;
  const history = previous
    ? [
        ...previous.history,
        { revision: structuredClone(previous.revision), units: structuredClone(previous.units) },
      ]
    : [];
  // Revalidation is conservative: no old receipt is renamed into the new revision.
  group.unitPlan = {
    finalSpentMs: finalBudgetSpent(previous),
    revision: structuredClone(plan),
    cursor: 0,
    units: plan.units.map((u) => ({ unitId: u.id, criteria: [...u.criteria], status: 'planned' })),
    history,
    assignments: previous?.assignments ?? [],
  };
}

export function advanceUnit(m: Ctx, group: Group, attempt: Attempt): boolean {
  const plan = group.unitPlan;
  if (!plan || attempt.stepId !== m.state.run.unitPlan?.stepId) return false;
  const current = plan.units[plan.cursor];
  if (!current || current.status !== 'checking') return true;
  current.status = 'accepted';
  current.handoff = {
    seq: attempt.seq,
    revision: plan.revision.revision,
    receiptIds: attempt.report!.implementation!.checks.flatMap((c) =>
      c.receiptId ? [c.receiptId] : [],
    ),
    ...(attempt.report!.submission
      ? { submission: structuredClone(attempt.report!.submission) }
      : {}),
  };
  plan.cursor += 1;
  if (group.singleUnit) plan.assignments.push(structuredClone(group.singleUnit));
  group.status = 'queued';
  group.pending = freshPending(attempt.stepIndex);
  if (plan.cursor === plan.units.length) {
    startFinal(m, group, attempt);
  }
  return true;
}

export function startFinal(m: Ctx, group: Group, attempt: Attempt): void {
  const plan = group.unitPlan!;
  if (group.singleUnit?.admissions.some((a) => !a.exited || (a.spawned && !a.runtimeExited)))
    throw rejected('unitPlan final writer exit is unknown');
  const policy = m.state.run.implementationContinuation!;
  const previous = plan.final;
  if (m.state.run.hold !== null) {
    plan.final = {
      status: 'pending',
      attempt: previous?.attempt ?? 0,
      startedAt: m.now,
      reservedMs: 0,
      spentMs: previous?.spentMs ?? 0,
      receiptIds: previous?.receiptIds ?? [],
    };
    group.status = 'queued';
    group.pending = freshPending(attempt.stepIndex);
    return;
  }
  const spent = (group.singleUnit?.spentMs ?? 0) + finalBudgetSpent(plan);
  const first = group.attempts.find((a) => a.input.singleUnit)?.startedAt ?? m.now;
  const reserve = Math.min(
    policy.attemptTimeoutMs,
    policy.stepAgentMs - spent,
    policy.stepWallMs - (m.now - first),
  );
  if (reserve < policy.minAttemptMs) {
    plan.final = {
      status: 'failed',
      attempt: previous?.attempt ?? 0,
      startedAt: m.now,
      reservedMs: 0,
      spentMs: previous?.spentMs ?? 0,
      receiptIds: previous?.receiptIds ?? [],
      reason: 'step budget exhausted',
    };
    group.status = 'needs_human';
    group.humanOnly = 'request';
    group.question = 'unitPlan final step budget exhausted; retry cannot refill the budget';
    group.pending = freshPending(attempt.stepIndex);
    return;
  }
  plan.final = {
    status: 'running',
    attempt: (previous?.attempt ?? 0) + 1,
    startedAt: m.now,
    reservedMs: reserve,
    spentMs: previous?.spentMs ?? 0,
    receiptIds: previous?.receiptIds ?? [],
  };
  group.status = 'running';
  group.reason = null;
  group.pending = null;
  m.effects.push({
    kind: 'run_unit_final',
    run: m.state.run.id,
    group: group.slug,
    seq: attempt.seq,
  });
}

export function resumeUnitFinals(m: Ctx): void {
  if (m.state.run.hold !== null) return;
  for (const group of m.state.groups)
    if (group.status === 'queued' && group.unitPlan?.final?.status === 'pending')
      startFinal(m, group, group.attempts.at(-1)!);
}

export function projectUnitStatus(m: Ctx): void {
  for (const group of m.state.groups) {
    const plan = group.unitPlan;
    if (plan?.final?.status === 'pending' && group.status === 'cancelled') {
      plan.final.status = 'failed';
      plan.final.reason = 'Final gate cancelled before admission';
    }
    if (
      plan?.final?.status === 'running' &&
      (m.state.run.hold !== null || group.status === 'cancelled')
    ) {
      chargeFinalReservation(plan);
      plan.final.status = 'failed';
      plan.final.reason = 'Final gate revoked; physical check cleanup is required';
      if (group.status !== 'cancelled') {
        group.status = 'failed';
        group.reason = plan.final.reason;
        group.pending = freshPending(group.attempts.at(-1)!.stepIndex);
      }
    }
    const unit = plan?.units[plan.cursor];
    if (!unit || unit.status === 'accepted') continue;
    if (['failed', 'cancelled', 'needs_human'].includes(group.status)) {
      // The git ack remains authorized while an outside-change question defers its verdict.
      const deferred = group.attempts.find((a) => a.seq === group.pending?.deferredVerdict);
      if (deferred?.report?.handoff === 'accepted' && deferred.status === 'finished') continue;
      unit.status = 'blocked';
      unit.reason = group.reason ?? group.question ?? 'Execution is blocked';
    }
  }
}

export function finishFinal(
  m: Ctx,
  slug: string,
  seq: number,
  receiptIds: string[],
  elapsedMs: number,
  error?: string,
): void {
  const group = m.state.groups.find((g) => g.slug === slug);
  const plan = group?.unitPlan;
  const attempt = group?.attempts.at(-1);
  if (
    !group ||
    !plan ||
    plan.final?.status !== 'running' ||
    attempt?.seq !== seq ||
    group.status !== 'running'
  )
    return;
  plan.final.spentMs += Math.max(0, elapsedMs);
  const implementation = {
    files: [
      ...new Set(
        plan.units.flatMap(
          (u) =>
            group.attempts.find((a) => a.seq === u.handoff?.seq)?.report?.implementation?.files ??
            [],
        ),
      ),
    ],
    resolutions: plan.units.flatMap(
      (u) =>
        group.attempts.find((a) => a.seq === u.handoff?.seq)?.report?.implementation?.resolutions ??
        [],
    ),
    checks: receiptIds.map((receiptId) => ({ receiptId })),
  };
  const problem =
    error ??
    validateImplementationResolutions(
      openFindings(group, attempt.input.review!.reviewerStep),
      implementation,
    ) ??
    (m.verification
      ? resolveVerificationReport(
          implementation,
          attempt.input.review!.requiredChecks,
          m.verification,
          'final',
          plan.revision.finalCheckIds,
        ).problem
      : 'missing fresh final verification facts');
  plan.final.receiptIds = [...receiptIds];
  if (problem) {
    plan.final.status = 'failed';
    plan.final.reason = problem;
    group.status = 'failed';
    group.reason = problem;
    group.pending = freshPending(attempt.stepIndex);
    return;
  }
  plan.final.status = 'passed';
  attempt.report!.finalImplementation = implementation;
  finishStep(m, group, attempt, attempt.report!);
}
