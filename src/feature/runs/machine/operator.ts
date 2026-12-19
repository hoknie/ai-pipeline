import { isRejected, rejected } from '../../../platform/errors/index.ts';
import {
  activeManagedStep,
  findGroup,
  findingsText,
  freshPending,
  isTerminal,
  openFindings,
  reviewStep,
  specialistOfStep,
  stepsOf,
  type Group,
  type RunState,
} from '../types/index.ts';
import type { OperatorAction } from '../types/operator/command.ts';
import {
  CHECK_ADMISSION_LIMIT,
  CHECK_RERUN_REASON_LIMIT,
} from '../types/verification/admission.ts';
import { authorizeCheck } from '../types/verification/scope/authorization.ts';
import {
  sameVerificationScope,
  supersededVerificationReceipt,
} from '../types/verification/receipt.ts';
import { currentVerificationScope } from '../types/verification/scope/current.ts';
import { assertUnitScope, singleUnitScope } from '../types/unit/index.ts';
import type { Ctx } from './events.ts';
import { recoveryAdmission } from './review/cycle.ts';
import { continuationApplies, continuationBudget, unitExitPending } from './unit/budget.ts';
import { assertUnitRetry } from './unit/continuation.ts';

import { canLaunchPlanLeg } from './unit-plan/planner-route.ts';
function strategy(
  state: RunState,
  group: Group,
  step: string,
  now: number,
  unavailable?: ReadonlySet<string>,
) {
  const plan = group.unitPlan;
  if (
    !state.run.unitPlan ||
    !plan?.revision.units[plan.cursor] ||
    plan.final ||
    group.status !== 'failed' ||
    group.pending?.recoveryFor
  )
    return;
  if (
    group.attempts.some((attempt) => attempt.awaitingExit || attempt.status === 'running') ||
    group.singleUnit?.admissions.some(
      (item) => !item.exited || (item.spawned && !item.runtimeExited),
    )
  )
    return;
  const steps = stepsOf(state.run, group);
  const reviewer = reviewStep(state.run, group, step);
  if (
    !reviewer ||
    reviewer.onReject?.goto !== step ||
    group.singleUnit?.continuation?.stopReason ||
    (continuationApplies(state, group, step) && continuationBudget(state, group, now).reason)
  )
    return;
  const findings = openFindings(group, reviewer.id);
  if (!findings.length) return;
  const index = recoveryAdmission(
    group,
    steps,
    reviewer.id,
    (group.rejections[reviewer.id] ?? 0) + 1,
  );
  if (typeof index !== 'number' || state.run.skippedSteps.includes(steps[index]!.id)) return;
  const specialist = specialistOfStep(state.run, group, steps[index]!);
  if (
    !specialist ||
    !canLaunchPlanLeg(
      state.run,
      specialist,
      steps[index]!.id,
      { ...freshPending(index), recoveryFor: reviewer.id },
      group,
      unavailable,
    )
  )
    return;
  const pin = state.run.provider;
  if (
    pin !== null &&
    !state.run.config.chains.some(
      (chain) =>
        chain.slug === specialist.runtimeChain &&
        chain.enabled &&
        chain.runtimes.some((item) => item.enabled && item.provider === pin),
    )
  )
    return;
  return {
    index,
    reviewer: reviewer.id,
    feedback: findingsText(findings),
    parent: plan.revision.revision,
  };
}

export function operatorCheckAttempt(state: RunState, group: Group, step: string) {
  const attempt = group.attempts.at(-1);
  if (
    group.status !== 'running' ||
    attempt?.status !== 'running' ||
    attempt.stepId !== step ||
    attempt.report !== null ||
    attempt.reason !== null ||
    state.run.hold !== null ||
    group.humanOnly ||
    (state.run.provider !== null && attempt.provider !== state.run.provider) ||
    !attempt.input.review?.verification ||
    group.singleUnit?.continuation?.stopReason
  )
    return;
  try {
    assertUnitScope(state, group, attempt, singleUnitScope(state, group, attempt));
    return attempt;
  } catch (error) {
    if (!isRejected(error)) throw error;
  }
}

export function eligibleReruns(state: RunState, group: Group, step: string) {
  const attempt = operatorCheckAttempt(state, group, step);
  if (!attempt) return [];
  const receipts =
    state.verificationReceipts?.filter(
      (receipt) =>
        receipt.managed && receipt.groupId === group.slug && receipt.attemptSeq === attempt.seq,
    ) ?? [];
  if (receipts.length >= CHECK_ADMISSION_LIMIT || receipts.some((r) => r.status === 'running'))
    return [];
  try {
    const scope = currentVerificationScope(state, group, attempt);
    return receipts.filter((receipt) => {
      if (
        !receipt.completion ||
        (state.run.unitPlan && receipt.scope !== 'target') ||
        !sameVerificationScope(receipt, { ...scope, scope: receipt.scope }) ||
        supersededVerificationReceipt(receipt, receipts)
      )
        return false;
      try {
        const check = authorizeCheck(state, group, attempt, receipt.checkId);
        return (
          check.scope === receipt.scope &&
          check.revision === receipt.definition.revision &&
          check.source === receipt.definition.source
        );
      } catch (error) {
        if (!isRejected(error)) throw error;
        return false;
      }
    });
  } catch (error) {
    if (!isRejected(error)) throw error;
    return [];
  }
}

/** State eligibility only; the transport intersects it with live permissions. */
function operatorActions(
  state: RunState,
  slug: string,
  step: string,
  now: number,
): OperatorAction[] {
  const actions: OperatorAction[] = [];
  const group = findGroup(state, slug);
  if (
    !group ||
    !state.groups.includes(group) ||
    state.run.cleanedAt !== null ||
    state.run.probeOf !== null ||
    step !== activeManagedStep(state, group)
  )
    return actions;
  const last = group.attempts.at(-1);
  if (!isTerminal(group.status)) {
    if (state.run.hold === null && state.run.finishedAt === null) actions.push('pause');
    if (!group.mergeInFlight) actions.push('cancel');
  }
  if (group.humanOnly || group.status === 'needs_human') return actions;
  if (
    state.run.hold === 'paused' &&
    state.operatorPaused &&
    !isTerminal(group.status) &&
    !state.groups.some(
      (item) =>
        unitExitPending(state, item) ||
        item.attempts.some(
          (attempt) =>
            attempt.awaitingExit ||
            (attempt.status === 'running' && attempt.reason?.kind === 'paused'),
        ),
    )
  )
    actions.push('continue');
  if (state.run.hold !== null) return actions;
  if (
    group.status === 'failed' &&
    group.singleUnit?.continuation?.intentSeq !== undefined &&
    group.unitPlan?.final?.status !== 'failed'
  ) {
    const context = { state, now } as Ctx;
    try {
      assertUnitRetry(context, group, true, last?.seq);
      actions.push('continue');
    } catch (error) {
      if (!isRejected(error)) throw error;
    }
  }
  if (eligibleReruns(state, group, step).length) actions.push('rerun');
  if (strategy(state, group, step, now)) actions.push('strategy');
  return actions;
}

export function operatorControls(state: RunState, group: string, step: string, now: number) {
  return { revision: state.revision ?? 0, actions: operatorActions(state, group, step, now) };
}

/** Uses the ordinary recovery role and scheduler; the planner report still owns plan parent CAS. */
export function operatorStrategy(
  m: Ctx,
  slug: string,
  step: string,
  parentRevision: string,
  reason: string,
): void {
  const group = findGroup(m.state, slug);
  const route =
    group &&
    operatorActions(m.state, slug, step, m.now).includes('strategy') &&
    strategy(m.state, group, step, m.now, m.unavailableRuntimes);
  if (!group || !route) throw rejected('strategy is not available for this step');
  if (parentRevision !== route.parent) throw rejected('strategy parent revision is stale');
  if (!reason.trim() || reason.length > CHECK_RERUN_REASON_LIMIT)
    throw rejected('strategy requires a bounded reason');
  group.status = 'queued';
  group.reason = null;
  group.pending = {
    ...freshPending(route.index),
    recoveryFor: route.reviewer,
    feedback: `Operator requested strategy review: ${reason}\n\n${route.feedback}`,
  };
}
