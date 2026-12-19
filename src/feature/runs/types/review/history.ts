import { causeHistory, reviewAudit } from './audit.ts';
import { isSkipped } from '../skip.ts';
import { caseContext, repeatCases } from './cases.ts';
import {
  blocksReview,
  type ReviewAssignment,
  type ReviewFinding,
} from '../../../agents/types/index.ts';
import type { Step } from '../../../swarm-config/types/index.ts';
import {
  groupPipeline,
  stepSpecialist,
  type Specialist,
} from '../../../swarm-config/types/index.ts';
import type { Attempt } from '../attempt.ts';
import { stepsOf, type Group, type Pending } from '../group.ts';
import { runPipeline, type Run } from '../run.ts';

export function escalatedSpecialist(
  run: Run,
  group: Group,
  stepId: string | undefined,
): Specialist | undefined {
  if (!stepId) return undefined;
  const reviewer = groupPipeline(run.config, runPipeline(run)).steps.find(
    (item) => item.onReject?.goto === stepId && item.onReject?.review?.escalationSpecialist,
  );
  const slug = reviewer?.onReject?.review?.escalationSpecialist;
  return slug && reviewer && recoveryUsed(group, reviewer.id, true)
    ? stepSpecialist(run.config, { specialist: slug })
    : undefined;
}

export function reviewHistory(group: Group, reviewerStep: string, before = Infinity): Attempt[] {
  return group.attempts.filter(
    (item) =>
      item.seq < before &&
      item.stepId === reviewerStep &&
      item.status === 'finished' &&
      (!item.input.review?.revision || item.report?.handoff === 'accepted') &&
      item.input.review?.audit?.stage !== 'design' &&
      item.report?.review &&
      !(item.report.verdict === 'done' && item.input.humanReview && !item.input.reviewed) &&
      item.report.verdict !== 'needs_human',
  );
}

export function openFindings(
  group: Group,
  reviewerStep: string,
  before = Infinity,
): ReviewFinding[] {
  return reviewHistory(group, reviewerStep, before).at(-1)?.report?.review?.findings ?? [];
}

export function recoveryUsed(group: Group, reviewerStep: string, reviewOnly = false): boolean {
  return group.attempts.some(
    (item) =>
      (item.input.review?.role === 'recovery' || !!item.input.review?.progressRecovery) &&
      item.input.review.reviewerStep === reviewerStep &&
      (!reviewOnly || !item.input.review.progressRecovery),
  );
}

export function repeatedBlockers(group: Group, reviewer: string, threshold: number) {
  const history = reviewHistory(group, reviewer);
  if (!history.at(-1)?.input.review?.protocol) return [];
  if (history.at(-1)?.input.review?.audit) return causeHistory(history).recurring;
  const resets = group.attempts.filter(
    (a) =>
      a.input.review?.reviewerStep === reviewer &&
      a.input.review.role === 'recovery' &&
      !!a.report?.strategy,
  );
  return repeatCases(history, resets.slice(0, 1), threshold);
}

export function stagnantRounds(group: Group, reviewerStep: string): number {
  let previous: ReviewFinding[] = [];
  let count = 0;
  let previousSeq = 0;
  const recoveries = group.attempts.filter(
    (item) =>
      item.input.review?.role === 'recovery' && item.input.review.reviewerStep === reviewerStep,
  );
  // Only the plan-owning cycle adds replacements; other cycles and legacy keep their resets.
  const replacements = group.unitPlan && recoveries.some((item) => item.report?.plan);
  const resets = replacements ? recoveries.slice(0, 1) : recoveries;
  for (const attempt of reviewHistory(group, reviewerStep)) {
    if (resets.some((item) => item.seq > previousSeq && item.seq < attempt.seq)) count = 0;
    const review = attempt.report?.review;
    if (!review) continue;
    const blocking = previous.filter(blocksReview);
    const closed = blocking.some((finding) =>
      review.resolved.some((item) => item.id === finding.id),
    );
    count =
      attempt.report?.verdict === 'rejected' && blocking.length > 0 && !closed ? count + 1 : 0;
    previous = review.findings;
    previousSeq = attempt.seq;
  }
  return count;
}

export function reviewStep(run: Run, group: Group, stepId: string): Step | undefined {
  const steps = stepsOf(run, group);
  return (
    steps.find((step) => step.id === stepId && step.onReject?.review) ??
    steps.find((step) => step.onReject?.review && step.onReject.goto === stepId)
  );
}

function acceptedImplementation(
  recent: Attempt[],
  run: Run,
  group: Group,
  reviewer: Step,
  afterSeq: number,
) {
  return recent.find(
    (item) =>
      item.status === 'finished' &&
      item.stepId === reviewer.onReject?.goto &&
      item.report?.verdict === 'done' &&
      item.report.handoff === 'accepted' &&
      item.seq > afterSeq &&
      item.input.review?.role === 'implementation' &&
      item.input.review.revision?.run === run.id &&
      item.input.review.revision.group === group.slug &&
      item.input.review.revision.reviewerStep === reviewer.id &&
      item.input.review.revision.implementationSeq === item.seq &&
      item.report.implementation,
  );
}

function participants(run: Run, group: Group, pending: Pending) {
  const steps = stepsOf(run, group);
  const current = steps[pending.stepIndex];
  const last = group.attempts.at(-1);
  const continuing =
    last?.stepId === current?.id &&
    last?.input.review?.role === 'recovery' &&
    (last.report?.verdict !== 'done' || pending.reviewed)
      ? last.input.review.reviewerStep
      : undefined;
  const recoveryFor = pending.recoveryFor ?? continuing;
  const reviewer = recoveryFor
    ? steps.find((step) => step.id === recoveryFor)
    : current
      ? reviewStep(run, group, current.id)
      : undefined;
  return { current, reviewer, recoveryFor, continuing, last };
}

export function reviewAssignment(
  run: Run,
  group: Group,
  pending: Pending,
): ReviewAssignment | undefined {
  const { current, reviewer, recoveryFor, continuing, last } = participants(run, group, pending);
  const policy = reviewer?.onReject?.review;
  if (!reviewer || !policy) return undefined;
  const frozen = run.verificationPolicy;
  if (frozen && frozen.v !== 1) throw new Error('unsupported frozen verification policy version');
  const pipeline = groupPipeline(run.config, runPipeline(run));
  const verification = frozen?.pipelines[pipeline.id]?.[reviewer.id];
  const recent = [...group.attempts].reverse();
  const history = reviewHistory(group, reviewer.id);
  const previous = history.at(-1);
  const repair =
    run.unitEscalation && pending.progressRecovery && current?.id === reviewer.onReject?.goto;
  const role =
    recoveryFor && !repair ? 'recovery' : current?.id === reviewer.id ? 'review' : 'implementation';
  const implementation = acceptedImplementation(
    recent,
    run,
    group,
    reviewer,
    role === 'review' ? (previous?.seq ?? 0) : -1,
  );
  const strategy = recent.find(
    (item) =>
      item.status === 'finished' &&
      item.input.review?.reviewerStep === reviewer.id &&
      item.report?.strategy,
  )?.report?.strategy;
  return {
    role,
    ...(policy.protocol
      ? {
          protocol: policy.protocol,
          familyMatrix: true as const,
          ...(policy.independentAudit && !isSkipped(run, reviewer.id)
            ? { audit: reviewAudit(group.attempts, reviewer.id, history) }
            : {}),
          ...(role === 'review' ? caseContext(history, group.attempts, implementation) : {}),
        }
      : {}),
    ...((repair || role === 'recovery') &&
    (pending.progressRecovery || (continuing && last?.input.review?.progressRecovery))
      ? { progressRecovery: pending.progressRecovery ?? last?.input.review?.progressRecovery }
      : {}),
    revision: {
      run: run.id,
      group: group.slug,
      reviewerStep: reviewer.id,
      implementationStep: reviewer.onReject!.goto,
      round: (group.rejections[reviewer.id] ?? 0) + 1,
      ...(role === 'implementation'
        ? { implementationSeq: (group.attempts.at(-1)?.seq ?? 0) + 1 }
        : implementation
          ? { implementationSeq: implementation.seq }
          : {}),
    },
    reviewerStep: reviewer.id,
    findings: assignedFindings(group, reviewer.id, role),
    requiredChecks: [...(verification?.requiredChecks ?? policy.requiredChecks)],
    ...(verification ? { verification: structuredClone(verification.policy) } : {}),
    ...(implementation?.report?.implementation &&
    !(policy.protocol && group.unitPlan && role !== 'review')
      ? {
          implementation:
            implementation.report.finalImplementation ?? implementation.report.implementation,
        }
      : {}),
    ...(strategy ? { strategy } : {}),
  };
}

function assignedFindings(
  group: Group,
  reviewer: string,
  role: ReviewAssignment['role'],
): ReviewFinding[] {
  const unit =
    role === 'implementation' ? group.unitPlan?.revision.units[group.unitPlan.cursor] : undefined;
  return openFindings(group, reviewer).filter((f) => !unit || unit.findingRefs.includes(f.id));
}

export function findingsText(findings: ReviewFinding[]): string {
  return findings
    .map(
      (item) =>
        `[${item.id}] ${item.severity}: ${item.file}\n${item.scenario}\nExpected: ${item.expected}\nEvidence: ${item.evidence}\nOrigin: ${item.origin}: ${item.reason}`,
    )
    .join('\n\n');
}
