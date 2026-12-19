import {
  activeContinuationStop,
  implementationBalance,
  unitExitBarrier,
} from '../../../machine/unit/budget.ts';
import {
  describeFailReason,
  stepsOf,
  type Attempt,
  type Group,
  type RunState,
} from '../../../types/index.ts';
import {
  MANAGED_CONTINUATION_STOP_CODES,
  type ManagedReasonCode,
  type ManagedUnitView,
} from '../../../types/observations/managed.ts';
import { stepTime } from './step-time.ts';

const SYSTEM_REASON_TEXT: Partial<Record<ManagedReasonCode, string>> = {
  'awaiting-writer-exit': 'Waiting for the previous writer’s process tree to exit.',
  'awaiting-runtime-exit': 'Waiting for final telemetry from the previous runtime.',
  ready_to_continue: 'Ready to continue implementation.',
};

function unitHandoff(
  unit: NonNullable<Group['unitPlan']>['units'][number],
  fence: Attempt | undefined,
): ManagedUnitView['handoff'] {
  if (!unit.handoff || unit.status !== 'accepted') return null;
  const { seq, revision, receiptIds, submission } = unit.handoff;
  if (fence && seq > fence.seq) return null;
  return { seq, revision, receiptIds, paths: submission?.paths ?? null };
}

function planAt(group: Group, fence: Attempt | undefined) {
  const plan = group.unitPlan;
  if (!plan || !fence) return plan;
  const revision = fence.input.singleUnit?.planRevision;
  if (!revision) return undefined;
  return plan.revision.revision === revision
    ? plan
    : plan.history.find((record) => record.revision.revision === revision);
}

function unitsOf(
  state: RunState,
  group: Group,
  attempt: Attempt | undefined,
  fence: Attempt | undefined,
  awaitingSingleUnit: boolean,
  awaitingPlanAdmission: boolean,
  showBlockedReason: boolean,
): ManagedUnitView[] {
  const plan = planAt(group, fence);
  if (plan) {
    const { revision, units } = plan;
    return revision.units.map((unit, index) => {
      const current = units.find((x) => x.unitId === unit.id);
      const handoff = current ? unitHandoff(current, fence) : null;
      const queued =
        awaitingPlanAdmission && index === group.unitPlan?.cursor && current?.status === 'blocked';
      return {
        id: unit.id,
        goal: unit.goal,
        criteria: unit.criteria,
        status: fence
          ? handoff
            ? 'accepted'
            : fence.input.singleUnit?.unitId === unit.id
              ? fence.status
              : 'unknown'
          : queued
            ? 'queued'
            : (current?.status ?? 'planned'),
        ...(showBlockedReason && current?.status === 'blocked' && current.reason
          ? { reason: current.reason }
          : {}),
        handoff,
      };
    });
  }
  if (!state.run.singleUnit) return [];
  const accepted = !awaitingSingleUnit && attempt?.report?.handoff === 'accepted' ? attempt : null;
  const report = accepted?.report;
  return [
    {
      id: fence?.input.singleUnit?.unitId ?? state.run.singleUnit.unitId,
      goal: group.title,
      criteria: [],
      status: accepted
        ? 'accepted'
        : (fence?.status ?? (attempt || awaitingSingleUnit ? group.status : 'planned')),
      handoff:
        report && accepted
          ? {
              seq: accepted.seq,
              revision:
                accepted.input.singleUnit?.planRevision ?? state.run.singleUnit.planRevision,
              paths: report.submission?.paths ?? null,
              receiptIds:
                report.implementation?.checks.flatMap((check) =>
                  check.receiptId ? [check.receiptId] : [],
                ) ?? [],
            }
          : null,
    },
  ];
}

function awaitingSingleUnit(
  state: RunState,
  group: Group,
  currentStep: string | undefined,
  step: string,
  attempt: Attempt | undefined,
) {
  if (state.run.unitPlan) return false;
  // The routing marker is written only when the rejection actually takes effect.
  // Pending can already point to recovery or be replaced by a continuation stop.
  if (attempt?.report?.handoff === 'accepted' && reviewReturned(group, attempt)) return true;
  // Retain pending-step behavior for non-review restarts and older snapshots.
  // A question about the accepted handoff itself is not a return.
  return (
    currentStep === step && (group.status !== 'needs_human' || group.pending?.askedBy !== undefined)
  );
}

function reviewReturned(group: Group, attempt: Attempt): boolean {
  return (
    group.decisions.some(
      (decision) =>
        decision.reviewOutcome === 'changes' &&
        decision.attemptSeq === attempt.seq &&
        decision.stepId === attempt.stepId,
    ) ||
    group.attempts.some((candidate) => {
      const review = candidate.input.review;
      return (
        candidate.report?.rejection?.reason === 'review_return' &&
        review?.role === 'review' &&
        review.revision?.implementationStep === attempt.stepId &&
        review.revision.implementationSeq === attempt.seq
      );
    })
  );
}

function liveReasonCode(
  state: RunState,
  group: Group,
  attempt: Attempt | undefined,
  question: string | null,
  stop: string | undefined,
): ManagedReasonCode | null {
  if (question !== null && !stop) return null;
  const barrier = unitExitBarrier(state, group, true);
  if (barrier) return barrier;
  if (stop) return MANAGED_CONTINUATION_STOP_CODES.find((code) => code === stop) ?? null;
  const wallet = group.singleUnit?.continuation;
  return group.status === 'failed' &&
    wallet?.intentSeq !== undefined &&
    wallet.intentSeq === attempt?.seq &&
    wallet.reason === 'ready_to_continue'
    ? 'ready_to_continue'
    : null;
}

function finalGateOf(group: Group, fence: Attempt | undefined, allAccepted: boolean) {
  if (fence?.report?.finalImplementation) return 'passed' as const;
  if (!fence && group.unitPlan?.final) return group.unitPlan.final.status;
  return allAccepted ? ('unknown' as const) : undefined;
}

function phaseOf(
  historical: boolean,
  finalGate: ReturnType<typeof finalGateOf>,
  units: ManagedUnitView[],
  allAccepted: boolean,
  waitingForReview: boolean,
  returned: boolean,
) {
  if (!units.length) return historical ? 'unknown' : 'awaiting-plan';
  if (!allAccepted || (finalGate && finalGate !== 'passed')) return 'active';
  if (!historical && (waitingForReview || returned)) return 'active';
  return 'complete';
}

function planRevisionOf(state: RunState, group: Group, fence: Attempt | undefined) {
  const snapshot = state.run.singleUnit?.planRevision ?? null;
  return fence
    ? (fence.input.singleUnit?.planRevision ?? snapshot)
    : (group.unitPlan?.revision.revision ?? group.singleUnit?.planRevision ?? snapshot);
}

function previousFailureOf(
  group: Group,
  attempt: Attempt | undefined,
  reasonCode: ManagedReasonCode | null,
  stop: string | undefined,
) {
  // A canonical stop can have diagnostic prose rather than a translatable code.
  // Do not substitute an older failed step for the attempt that actually stopped.
  const failed = stop ? group.attempts.at(-1) : reasonCode ? attempt : undefined;
  return failed?.status === 'failed' &&
    failed.reason &&
    (failed === attempt || group.singleUnit?.admissions.at(-1)?.attemptSeq === failed.seq)
    ? { previousFailure: { seq: failed.seq, reason: describeFailReason(failed.reason) } }
    : {};
}

/** Read only saved facts and the daemon's clock; do not subtract one interval from another. */
export function managedStep(
  state: RunState,
  group: Group,
  step: string,
  seq: number | null,
  now: number,
  historical = false,
) {
  if (
    (state.run.unitPlan?.stepId ?? state.run.singleUnit?.stepId) !== step ||
    !state.groups.includes(group)
  )
    return undefined;
  const steps = stepsOf(state.run, group);
  if (!steps.some((s) => s.id === step)) return undefined;
  const attempt = historical
    ? group.attempts.find((a) => a.seq === seq && a.stepId === step)
    : group.attempts.findLast((a) => a.stepId === step);
  if (historical && !attempt) return undefined;
  const fence = historical ? attempt : undefined;
  const pendingStep = steps[group.pending?.stepIndex ?? -1]?.id;
  const pendingSingleUnit =
    !historical && awaitingSingleUnit(state, group, pendingStep, step, attempt);
  const blocked = !historical && ['failed', 'cancelled', 'needs_human'].includes(group.status);
  const question = !historical && group.status === 'needs_human' ? group.question : null;
  const stop =
    !historical && state.run.implementationContinuation ? activeContinuationStop(group) : undefined;
  const reasonCode = historical ? null : liveReasonCode(state, group, attempt, question, stop);
  const units = unitsOf(
    state,
    group,
    attempt,
    fence,
    pendingSingleUnit,
    !historical && group.status === 'queued' && pendingStep === step,
    blocked && reasonCode === null,
  );
  const allAccepted = units.length > 0 && units.every((unit) => unit.status === 'accepted');
  const finalGate = state.run.unitPlan ? finalGateOf(group, fence, allAccepted) : undefined;
  const unit = historical
    ? units.find((u) => u.id === attempt?.input.singleUnit?.unitId)
    : units.find((u) => u.status !== 'accepted');
  const failure = attempt?.reason ? describeFailReason(attempt.reason) : null;
  const reason = historical
    ? failure
    : ((reasonCode && SYSTEM_REASON_TEXT[reasonCode]) ??
      question ??
      group.unitPlan?.final?.reason ??
      (blocked ? (group.reason ?? unit?.reason ?? failure) : null));
  const report = attempt?.report;
  // Cancellation retains the question and its exact deferred handoff for retry.
  const waitingForReview =
    pendingStep === step &&
    (group.humanOnly === 'review' || (attempt && group.pending?.deferredVerdict === attempt.seq));
  const returned = !!attempt && reviewReturned(group, attempt);
  const phase = phaseOf(historical, finalGate, units, allAccepted, !!waitingForReview, returned);
  return {
    step,
    phase,
    units,
    currentUnitId: unit?.id ?? null,
    status: historical ? attempt!.status : group.status,
    ...(historical ? { historical: true as const } : {}),
    ...(finalGate ? { finalGate } : {}),
    ...(reasonCode ? { reasonCode } : {}),
    reason,
    ...previousFailureOf(group, attempt, reasonCode, stop),
    planRevision: planRevisionOf(state, group, fence),
    claim:
      report && !(pendingSingleUnit && report.handoff === 'accepted')
        ? { summary: report.summary, accepted: report.handoff === 'accepted' }
        : null,
    budget: historical
      ? { attempts: null, wallMs: null, agentMs: null, tokens: null }
      : implementationBalance(state, group, now),
    time: stepTime(state, attempt, now, historical ? undefined : { group, phase }),
  } as const;
}
