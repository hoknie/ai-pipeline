import { blocksReview } from '../../../agents/types/index.ts';
import type { Attempt, Group, RunState } from '../../types/index.ts';
import type { ImplementationProgressDecision as Decision } from '../../types/observations/decision.ts';
import { reviewHistory, reviewStep } from '../../types/review/history.ts';
import { singleUnitScope } from '../../types/unit/scope.ts';
import type { UnitScope } from '../../types/unit/model.ts';
import { basis, receiptDecision } from './decision-receipts.ts';

type Basis = Omit<Decision, 'id'>;

function assignmentMatches(
  scope: UnitScope | undefined,
  unit: NonNullable<Group['singleUnit']>,
): boolean {
  return (
    !!scope &&
    scope.stepId === unit.stepId &&
    scope.unitId === unit.unitId &&
    scope.planRevision === unit.planRevision &&
    scope.unitRevision === unit.unitRevision &&
    scope.inputRev === unit.inputRev
  );
}

export function acceptedReviewOwner(
  state: RunState,
  group: Group,
  record: Attempt,
): Attempt | undefined {
  const review = record.input.review;
  const rev = review?.revision;
  if (
    record.status !== 'finished' ||
    record.report?.handoff !== 'accepted' ||
    review?.role !== 'review' ||
    !rev ||
    rev.run !== state.run.id ||
    rev.group !== group.slug ||
    rev.reviewerStep !== record.stepId
  )
    return;
  const owner = group.attempts.find((item) => item.seq === rev.implementationSeq);
  const implementation = owner?.input.review;
  if (
    !owner ||
    owner.seq >= record.seq ||
    owner.status !== 'finished' ||
    owner.report?.handoff !== 'accepted' ||
    owner.report.verdict !== 'done' ||
    !owner.report.implementation ||
    implementation?.role !== 'implementation' ||
    implementation.revision?.implementationSeq !== owner.seq ||
    implementation.revision.run !== rev.run ||
    implementation.revision.group !== rev.group ||
    implementation.reviewerStep !== record.stepId ||
    owner.stepId !== rev.implementationStep
  )
    return;
  return owner;
}

function reviewBasis(
  state: RunState,
  group: Group,
  a: Attempt,
  threshold: number,
  afterSeq: number,
): Basis | null {
  const latest = a.report?.review;
  if (a.report?.handoff !== 'accepted' || !latest) return null;
  const history = reviewHistory(group, a.stepId, a.seq + 1).reverse();
  for (const finding of latest.findings.filter(blocksReview)) {
    const refs: string[] = [];
    const revisions = new Set<number>();
    for (const record of history) {
      const owner = acceptedReviewOwner(state, group, record);
      if (
        !owner ||
        owner.seq <= afterSeq ||
        !assignmentMatches(singleUnitScope(state, group, owner), group.singleUnit!) ||
        record.report?.handoff !== 'accepted' ||
        record.report.verdict !== 'rejected' ||
        !record.report.review?.findings.some((f) => f.id === finding.id && blocksReview(f))
      )
        break;
      if (revisions.has(owner.seq)) continue;
      revisions.add(owner.seq);
      refs.unshift(`attempt:${record.seq}`);
    }
    if (refs.length > threshold)
      return basis(
        'repeated-error',
        `Finding ${finding.id} remains open after independent revisions.`,
        refs.slice(0, threshold + 1),
      );
  }
  if (latest.resolved.length)
    return basis(
      'progress',
      'The accepted review verified a finding closure.',
      latest.resolved.map((_, i) => `attempt:${a.seq}:resolved:${i}`),
    );
  return null;
}

function scopedReceiptBasis(
  state: RunState,
  attempt: Attempt,
  scope: UnitScope,
  receiptId: string | undefined,
  threshold: number,
  afterSeq: number,
): Basis | null {
  const receipts = state.verificationReceipts ?? [];
  const verification = attempt.input.review?.verification;
  if (!verification) return null;
  const index = receipts.findLastIndex(
    (r) =>
      (receiptId === undefined || r.id === receiptId) &&
      r.status !== 'running' &&
      !!r.completion &&
      r.runId === scope.runId &&
      r.groupId === scope.groupId &&
      r.stepId === scope.stepId &&
      r.unitId === scope.unitId &&
      r.attemptSeq === attempt.seq &&
      r.generation === scope.generation &&
      r.inputRev === scope.inputRev &&
      r.unitRevision === scope.unitRevision &&
      r.planRevision === scope.planRevision &&
      r.revision === verification.revision,
  );
  return index < 0
    ? null
    : receiptDecision(receipts, index, threshold, afterSeq, verification.checks);
}

/** Scope and thresholds come from daemon state, never the worker's report or activity counts. */
export function decideImplementationProgress(
  state: RunState,
  group: Group,
  attempt: Attempt,
  receiptId?: string,
): Decision | null {
  const policy = state.run.implementationProgress;
  const unit = group.singleUnit;
  if (
    !policy ||
    policy.v !== 1 ||
    policy.mode === 'off' ||
    !unit ||
    !state.groups.includes(group) ||
    group.attempts.at(-1) !== attempt
  )
    return null;
  const reviewer = reviewStep(state.run, group, unit.stepId);
  const threshold = reviewer?.onReject?.review?.stagnantRounds;
  if (!threshold || !reviewer) return null;
  const isReview = attempt.stepId === reviewer.id && attempt.input.review?.role === 'review';
  const owner = isReview ? acceptedReviewOwner(state, group, attempt) : attempt;
  const scope = owner && singleUnitScope(state, group, owner);
  if (!scope || !assignmentMatches(scope, unit) || owner?.input.review?.role !== 'implementation')
    return null;
  const afterSeq =
    group.attempts.findLast(
      (a) =>
        a.seq < attempt.seq &&
        (a.input.review?.role === 'recovery' || !!a.input.review?.progressRecovery) &&
        a.input.review.reviewerStep === reviewer.id,
    )?.seq ?? 0;
  const refs = [`attempt:${attempt.seq}`];
  let result: Basis | null = null;
  if (receiptId !== undefined) {
    result = scopedReceiptBasis(state, attempt, scope, receiptId, threshold, afterSeq);
    if (!result) return null;
  } else if (
    attempt.reason &&
    [
      'network',
      'usage_limit',
      'spawn',
      'git',
      'runtime_not_found',
      'runtime_disabled',
      'provider_missing',
    ].includes(attempt.reason.kind)
  ) {
    result = basis(
      'infra',
      `Daemon recorded ${attempt.reason.kind}; follow the existing failure path.`,
      refs,
    );
  } else if (isReview) {
    result = reviewBasis(state, group, attempt, threshold, afterSeq);
  } else {
    // An exit/timeout is not a new check result. Project the same scoped evidence
    // as on completion, even when there is no receipt id on this event.
    result = scopedReceiptBasis(state, attempt, scope, undefined, threshold, afterSeq);
    if (
      result?.class !== 'repeated-error' &&
      attempt.report?.handoff === 'accepted' &&
      attempt.report.verdict === 'done'
    )
      result = basis('progress', 'Implementation handoff accepted.', refs);
  }
  result ??= basis(
    'unknown',
    attempt.observations?.coverage === 'partial'
      ? 'Observation coverage is partial; no verified outcome establishes progress or a repeated failure.'
      : 'No verified outcome establishes progress or a repeated failure.',
    refs,
  );
  return identified(scope, result);
}

function identified(scope: UnitScope, result: Basis): Decision {
  const id = JSON.stringify([
    1,
    scope.runId,
    scope.groupId,
    scope.stepId,
    scope.unitId,
    scope.planRevision,
    scope.unitRevision,
    scope.inputRev,
    result.class,
    result.reason,
    result.refs,
  ]);
  return { id, ...result };
}
