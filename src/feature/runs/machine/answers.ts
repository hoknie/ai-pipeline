import { inheritRiskFields } from '../types/review/cases.ts';
import { AppError, rejected } from '../../../platform/errors/index.ts';
import {
  type PermissionsRefresh,
  type RegistryProjectRef,
  type Usage,
  refreshPermissions,
} from '../../agents/types/index.ts';
import {
  type Group,
  type ProposedGroup,
  type Report,
  findGroup,
  runPipeline,
  validateReport,
  validateCycleReport,
  findingsText,
} from '../types/index.ts';
import type { Ctx } from './events.ts';
import { verdictOf } from './exits.ts';
import { resumeVerdict } from './review/handoff.ts';
import { groupOf, runningAttempt } from './steps.ts';
import { questionsText } from './texts.ts';
import { continuationApplies } from './unit/budget.ts';
import { stopEscalation } from './unit/escalation.ts';
import { acceptPlanReport } from './unit-plan/revision.ts';
import { applyManagedReview, managedReviewAnswer } from './review/human-outcome.ts';

export function wrongStatus(group: Group, action: string, expected: string): AppError {
  return rejected(`group \`${group.slug}\` is ${group.status}; ${action} needs ${expected}`);
}

/** Takes the permissions of the current configuration into the snapshot of the run. */
export function refreshPermissionsOf(
  m: Ctx,
  group: Group,
  permissions: PermissionsRefresh | undefined,
): void {
  if (!permissions) return;
  const error = refreshPermissions(m.state.run.config, permissions);
  if (error !== null) group.warnings.push(`permissions not refreshed: ${error}`);
}

export function answerQuestion(
  m: Ctx,
  slug: string,
  answer: string,
  by: 'human' | 'autopilot' | 'observer',
  permissions?: PermissionsRefresh,
): void {
  if (answer.trim() === '') throw rejected('answer must not be empty');
  const group = groupOf(m, slug);
  if (group.status !== 'needs_human') throw wrongStatus(group, 'answer', 'needs_human');
  if (group.humanOnly !== null && by !== 'human')
    throw rejected(`group \`${slug}\` question is only for a person`);
  const last = group.attempts.at(-1);
  const askedBy = group.pending?.askedBy ?? group.pending?.deferredVerdict;
  const asking =
    askedBy !== undefined
      ? group.attempts.find((candidate) => candidate.seq === askedBy)
      : last && last.stepIndex === group.pending?.stepIndex
        ? last
        : undefined;
  const stepId =
    asking?.stepId ??
    group.attempts.find((candidate) => candidate.stepIndex === group.pending?.stepIndex)?.stepId ??
    last?.stepId ??
    '';
  const outcome = managedReviewAnswer(m.state.run, group, asking, answer);
  refreshPermissionsOf(m, group, permissions);
  group.decisions.push({
    stepId,
    question: group.question ?? '',
    answer,
    by,
    ...(asking ? { attemptSeq: asking.seq } : {}),
    ...(outcome ? { reviewOutcome: outcome.kind } : {}),
  });
  // Acknowledging exhausted final budget is not permission to queue a writer or refill it.
  if (
    (m.state.run.implementationProgress?.mode === 'enforce' &&
      group.singleUnit?.continuation?.stopReason) ||
    (group.unitPlan?.final?.status === 'failed' &&
      group.unitPlan.final.reason === 'step budget exhausted')
  )
    return;
  group.status = 'queued';
  group.question = null;
  group.questions = null;
  if (outcome) {
    group.humanOnly = null;
    applyManagedReview(m, group, asking!, outcome);
    return;
  }
  if (group.pending) {
    group.pending.humanAnswer = answer;
    delete group.pending.askedBy;
    if (group.humanOnly === 'review') group.pending.reviewed = true;
  }
  group.humanOnly = null;
  resumeVerdict(m, group, verdictOf);
}

/** Revocation ends authority, not identity evidence from the same still-retiring admission. */
export function recordSession(m: Ctx, slug: string, seq: number, sessionId: string): void {
  const group = findGroup(m.state, slug);
  const attempt = group?.attempts.at(-1);
  if (!attempt || attempt.seq !== seq || !sessionId) return;
  if (group && continuationApplies(m.state, group, attempt.stepId)) {
    const admission = group.singleUnit?.admissions.find((a) => a.attemptSeq === seq);
    if (admission) {
      if (!admission.spawned || (admission.exited && admission.runtimeExited)) return;
      admission.observedSessionId ??= sessionId;
      if (
        (attempt.sessionId && sessionId !== attempt.sessionId) ||
        (attempt.resumeSession && sessionId !== attempt.resumeSession) ||
        admission.observedSessionId !== sessionId
      ) {
        admission.sessionMismatch = true;
        if (!admission.revoked) {
          admission.revoked = true;
          m.effects.push({ kind: 'stop_attempt', run: m.state.run.id, group: slug, seq });
        }
        if (group.status !== 'cancelled') stopEscalation(group, attempt, 'session_mismatch');
      }
      if (admission.revoked || admission.exited || attempt.reason) return;
    }
  }
  if (attempt.status !== 'running') return;
  attempt.sessionId ??= sessionId;
}

export function recordUsage(m: Ctx, updates: { group: string; seq: number; usage: Usage }[]): void {
  for (const update of updates) {
    const group = findGroup(m.state, update.group);
    const attempt = group ? runningAttempt(group, update.seq) : undefined;
    if (attempt) attempt.usage = update.usage;
  }
}

/**
 * Puts the project of the service registry into the input of an attempt that has not started yet
 * and has none; for any other attempt the event is ignored.
 */
export function registryProjectResolved(
  m: Ctx,
  slug: string,
  seq: number,
  project: RegistryProjectRef,
): void {
  const group = findGroup(m.state, slug);
  const attempt = group ? runningAttempt(group, seq) : undefined;
  if (!attempt || attempt.input.registryProject !== undefined) return;
  if (attempt.sessionId !== null || attempt.usage !== null || attempt.report !== null) return;
  attempt.input.registryProject = { path: project.path, server: project.server };
}

export function reportAttempt(m: Ctx, slug: string, seq: number, report: Report): void {
  const group = groupOf(m, slug);
  const attempt = runningAttempt(group, seq);
  if (!attempt) throw rejected(`attempt ${seq} is not running`);
  if (continuationApplies(m.state, group, attempt.stepId)) {
    const admission = group.singleUnit?.admissions.find((a) => a.attemptSeq === seq);
    const expected = attempt.resumeSession ?? attempt.sessionId;
    if (!expected || admission?.sessionMismatch || admission?.observedSessionId !== expected)
      throw rejected(
        `attempt ${seq} has not confirmed the exact ${attempt.resumeSession ? 'resumed ' : ''}session`,
      );
  }
  if (attempt.reason?.kind === 'message') {
    throw rejected(`attempt ${seq} was interrupted by a message`);
  }
  const stopOnReport = attempt.runtime === 'pi' || attempt.runtime === 'opencode';
  if ((attempt.input.review || stopOnReport) && attempt.report !== null) {
    throw rejected(`attempt ${seq} already reported`);
  }
  if (report.implementation)
    report = { ...report, implementation: inheritRiskFields(attempt, report.implementation) };
  const problem = validateReport(report);
  if (problem !== null) throw rejected(`invalid report: ${problem}`);
  const cycleProblem = validateCycleReport(group, attempt, report, m.verification);
  if (cycleProblem !== null) throw rejected(`invalid report: ${cycleProblem}`);
  acceptPlanReport(m, group, attempt, report);
  attempt.report = {
    verdict: report.verdict,
    summary: report.summary,
    feedback: report.feedback?.trim()
      ? report.feedback
      : report.questions
        ? questionsText(report.questions)
        : report.review
          ? findingsText(report.review.findings) || null
          : null,
    ...(report.questions ? { questions: report.questions } : {}),
    ...(report.humanOnly ? { humanOnly: true } : {}),
    ...(report.review ? { review: structuredClone(report.review) } : {}),
    ...(report.implementation ? { implementation: structuredClone(report.implementation) } : {}),
    ...(report.strategy ? { strategy: structuredClone(report.strategy) } : {}),
    ...(report.plan ? { plan: structuredClone(report.plan) } : {}),
  };
  // Effects run only after persistence. The normal exit path still fences writes and collects usage.
  if (stopOnReport)
    m.effects.push({
      kind: 'stop_attempt',
      run: m.state.run.id,
      group: slug,
      seq,
      afterReport: true,
    });
}

export function proposeSplit(m: Ctx, seq: number, groups: ProposedGroup[]): void {
  const split = m.state.split;
  const attempt = split ? runningAttempt(split, seq) : undefined;
  if (!split || !attempt) throw rejected(`attempt ${seq} is not a running split step`);
  const maxGroups = runPipeline(m.state.run).split?.maxGroups ?? 1;
  if (groups.length < 1 || groups.length > maxGroups) {
    throw rejected(`propose from 1 to ${maxGroups} groups, got ${groups.length}`);
  }
  const empty = groups.findIndex((group) => group.title.trim() === '' || group.task.trim() === '');
  if (empty !== -1) throw rejected(`group ${empty + 1} needs a non-empty title and task`);
  attempt.proposal = groups.map((group) => ({ title: group.title.trim(), task: group.task }));
}

export function messageAttempt(m: Ctx, slug: string, seq: number, text: string): void {
  const attempt = runningAttempt(groupOf(m, slug), seq);
  if (!attempt) throw rejected(`attempt ${seq} is not running`);
  if (attempt.runtime === 'command') {
    throw rejected(`attempt ${seq} is a command; it takes no messages`);
  }
  if (attempt.report !== null) throw rejected(`attempt ${seq} already reported`);
  if (attempt.reason !== null) {
    throw rejected(`attempt ${seq} is already being interrupted`);
  }
  attempt.reason = { kind: 'message', text, at: m.now };
  m.effects.push({ kind: 'stop_attempt', run: m.state.run.id, group: slug, seq });
}
