import { checkDesign, checkAudit, checkStrategy } from './audit.ts';
import { checkRepairs, checkCases } from './cases.ts';
import { blocksReview } from '../../../agents/types/index.ts';
import type { ImplementationReport, ReviewFinding } from '../../../agents/types/index.ts';
import type { Attempt, Report } from '../attempt.ts';
import type { Group } from '../group.ts';
import { reviewHistory } from './history.ts';
import { sameVerificationFacts } from '../verification/equality.ts';
import { singleUnitView } from '../unit/index.ts';
import {
  resolveVerificationReport,
  type VerificationReportContext,
} from '../verification/reports.ts';

/** Semantic checks use earlier saved reports, never an agent's claim that a finding disappeared. */
export function validateCycleReport(
  group: Group,
  attempt: Attempt,
  report: Report,
  verification?: VerificationReportContext,
): string | null {
  const assignment = attempt.input.review;
  if (!assignment) return null;
  if (report.verdict === 'needs_human')
    return report.review || report.implementation || report.strategy
      ? 'needs_human uses feedback/questions; it cannot replace a completed structured handoff'
      : null;
  const revisionProblem = validateRevision(group, attempt);
  if (revisionProblem) return revisionProblem;
  if (assignment.role === 'review') {
    if (!report.review || report.implementation || report.strategy)
      return 'managed reviewer must supply review';
    if (assignment.audit?.stage === 'design')
      return report.verdict === 'done' ? checkDesign(report.review) : 'design must be done';
    return validateFindings(group, attempt, report);
  }
  if (report.verdict !== 'done')
    return 'continue your own work; use needs_human for a concrete external blocker';
  if (assignment.role === 'recovery') {
    return report.strategy && !report.review && !report.implementation
      ? checkStrategy(assignment, report.strategy)
      : 'recovery must supply strategy with testable slices';
  }
  return validateImplementation(group, attempt, report, verification);
}

function validateImplementation(
  group: Group,
  attempt: Attempt,
  report: Report,
  verification?: VerificationReportContext,
) {
  const assignment = attempt.input.review!;
  const implementation = report.implementation;
  if (!implementation || report.review || report.strategy)
    return 'managed implementer must supply implementation';
  const planned = group.unitPlan?.revision.units[group.unitPlan.cursor];
  const findings = planned
    ? assignment.findings.filter((f) => planned.findingRefs.includes(f.id))
    : assignment.findings;
  const resolutionsProblem = validateImplementationResolutions(
    findings,
    implementation,
    assignment.protocol === 'plan',
  );
  if (assignment.protocol) {
    const problem = checkRepairs(assignment, findings, implementation, !!planned);
    if (problem) return problem;
  }
  if (resolutionsProblem) return resolutionsProblem;
  if (assignment.verification) {
    const unit = singleUnitView(group);
    const accepted = unit?.stepId === attempt.stepId ? unit : undefined;
    if (!verification || !sameVerificationFacts(verification.policy, assignment.verification))
      return 'missing current daemon verification facts for frozen policy';
    if (
      verification.scope.runId !== assignment.revision!.run ||
      verification.scope.groupId !== group.slug ||
      verification.scope.stepId !== attempt.stepId ||
      verification.scope.unitId !== (accepted?.unitId ?? attempt.stepId) ||
      verification.scope.planRevision !== accepted?.planRevision ||
      verification.scope.unitRevision !== accepted?.unitRevision ||
      verification.scope.revision !== assignment.verification.revision ||
      verification.scope.attemptSeq !== attempt.seq ||
      verification.scope.generation !== attempt.generation ||
      verification.scope.inputRev !== (accepted?.inputRev ?? JSON.stringify(assignment.revision))
    )
      return 'daemon verification context belongs to another attempt';
    const plan = group.unitPlan;
    const planned = plan?.revision.units[plan.cursor];
    return resolveVerificationReport(
      implementation,
      planned ? [] : assignment.requiredChecks,
      verification,
      planned ? 'target' : 'final',
      planned?.checkIds,
    ).problem;
  }
  if (implementation.checks.some((check) => check.receiptId !== undefined))
    return 'receipt references require explicit verification policy';
  for (const command of assignment.requiredChecks) {
    if (!implementation.checks.some((item) => item.command === command && item.result === 'passed'))
      return `required check has not passed: ${command}`;
  }
  if (implementation.checks.some((check) => check.result === 'failed'))
    return 'fix failed checks before reporting done';
  return null;
}

/** Per-unit scopes share the registry; final completion checks the aggregate against all findings. */
export function validateImplementationResolutions(
  findings: readonly ReviewFinding[],
  implementation: ImplementationReport,
  planOnly = false,
): string | null {
  const blocking = findings.filter(blocksReview);
  if (!planOnly && blocking.length && !implementation.files.length)
    return 'no changed files: continue implementation or describe a concrete blocker';
  for (const finding of blocking)
    if (!implementation.resolutions.some((item) => item.id === finding.id))
      return `missing resolution and tests for ${finding.id}`;
  if (implementation.resolutions.some((item) => !findings.some((f) => f.id === item.id)))
    return 'resolution refers to an unknown finding';
  return null;
}

/** A session or a strategy is not a new implementation. Old snapshots fail closed. */
function validateRevision(group: Group, attempt: Attempt): string | null {
  const assignment = attempt.input.review!;
  const revision = assignment.revision;
  if (
    !revision ||
    revision.group !== group.slug ||
    revision.reviewerStep !== assignment.reviewerStep
  )
    return 'missing or foreign daemon review revision; return to implementation';
  if (revision.round !== (group.rejections[assignment.reviewerStep] ?? 0) + 1)
    return 'stale review round';
  if (assignment.role === 'recovery') return null;
  if (assignment.audit?.stage === 'design')
    return assignment.role === 'review' &&
      attempt.stepId === revision.reviewerStep &&
      revision.implementationSeq === undefined
      ? null
      : 'invalid design assignment';
  if (assignment.role === 'implementation')
    return revision.implementationSeq === attempt.seq &&
      revision.implementationStep === attempt.stepId
      ? null
      : 'implementation does not match its daemon revision';
  const implementation = group.attempts.find((item) => item.seq === revision.implementationSeq);
  const previous = reviewHistory(group, assignment.reviewerStep, attempt.seq).at(-1);
  const source = implementation?.input.review?.revision;
  if (
    attempt.stepId !== revision.reviewerStep ||
    !implementation ||
    implementation.seq >= attempt.seq ||
    implementation.seq <= (previous?.seq ?? 0) ||
    implementation.stepId !== revision.implementationStep ||
    implementation.input.review?.role !== 'implementation' ||
    implementation.status !== 'finished' ||
    implementation.report?.verdict !== 'done' ||
    implementation.report.handoff !== 'accepted' ||
    !source ||
    source.run !== revision.run ||
    source.group !== revision.group ||
    source.reviewerStep !== revision.reviewerStep ||
    source.round !== revision.round ||
    source.implementationSeq !== implementation.seq ||
    !sameVerificationFacts(
      assignment.implementation,
      implementation.report.finalImplementation ?? implementation.report.implementation,
    )
  )
    return 'review requires a fresh completed implementation of its daemon revision';
  return null;
}

function validateFindings(group: Group, attempt: Attempt, report: Report): string | null {
  const current = report.review;
  if (!current) return 'missing review';
  const history = reviewHistory(group, attempt.stepId, attempt.seq);
  if (attempt.input.review?.protocol) {
    if (attempt.input.review.audit) {
      const issue = checkAudit(attempt.input.review, current, report.verdict === 'done');
      if (issue) return issue;
    }
    const problem = checkCases(history, attempt.input.review, current);
    if (problem) return problem;
  }
  const previous = history.at(-1)?.report?.review?.findings ?? [];
  for (const finding of previous) {
    const next = current.findings.find((item) => item.id === finding.id);
    if (!next && !current.resolved.some((item) => item.id === finding.id))
      return `finding ${finding.id} needs an explicit verified closure`;
    if (next && blocksReview(finding) && !blocksReview(next))
      return `finding ${finding.id} must be resolved, not downgraded`;
  }
  for (const closure of current.resolved) {
    if (!previous.some((item) => item.id === closure.id))
      return `cannot close unknown or already closed finding ${closure.id}`;
  }
  for (const finding of current.findings) {
    if (previous.some((item) => item.id === finding.id)) continue;
    const seen = history.some((item) =>
      item.report?.review?.findings.some((old) => old.id === finding.id),
    );
    if (seen && finding.origin !== 'regression')
      return `reopened finding ${finding.id} must be a regression`;
    if (history.length > 0 && finding.origin === 'initial')
      return `new finding ${finding.id} must explain missed or regression origin`;
  }
  const blocked = current.findings.some(blocksReview);
  if ((report.verdict === 'rejected') !== blocked)
    return blocked
      ? 'blocking findings require rejected'
      : 'only blocker or major findings may reject work';
  return null;
}
