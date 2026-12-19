import {
  type Attempt,
  type FailReason,
  type Group,
  type OnLimit,
  type Report,
  actionPointOf,
  attemptStepLabel,
  describeFailReason,
  enterPoint,
  freshPending,
  groupSlugs,
  hasNextChainItem,
  isActionGroup,
  isMessageGroup,
  isRepairGroup,
  isResolveGroup,
  isServiceGroup,
  isSplitGroup,
  limitHolds,
  newGroup,
  specialistOfStep,
  stepsOf,
} from '../types/index.ts';
import { NETWORK_FAILURE_LIMIT } from '../../network/types/index.ts';
import {
  finishDelivery,
  finishMessageGroup,
  finishResolve,
  resolverDone,
} from './delivery-flow.ts';
import type { AttemptExit, Ctx } from './events.ts';
import { closeRepair } from './repair.ts';
import {
  askHuman,
  commitEffect,
  continueAfterMessage,
  continueAfterPause,
  failGroup,
  groupOf,
  rejectedStep,
  runningAttempt,
  waitForLimit,
} from './steps.ts';
import { finishStep } from './review/completion.ts';
import { acceptHandoff, askFromReport, lateUsage, stageHandoff } from './review/handoff.ts';
import { recordExitEvidence } from './review/handoff.ts';
import { deferUnitExit } from './unit/exits.ts';
import { exitFailure, isFailoverError, networkFailuresInRow } from './review/exit-failure.ts';
import { conversationRefused } from './conversations/fallback.ts';
import { continuationApplies } from './unit/budget.ts';
import { finishSessionConflict } from './unit/conversation.ts';
import { recoverableUnitFailure } from './unit/continuation.ts';
import { installPlan, advanceUnit } from './unit-plan/revision.ts';
import { finishAction } from './issuance/action-result.ts';
import { stopEscalation, stopPendingEscalation } from './unit/escalation.ts';

function failAttempt(
  m: Ctx,
  group: Group,
  attempt: Attempt,
  failure: FailReason,
  onLimit: OnLimit,
): void {
  attempt.status = 'failed';
  attempt.reason = failure;
  if (attempt.input.review?.progressRecovery && m.state.run.unitEscalation) {
    // The original typed reason stays on the attempt: its provider/reset and
    // network backoff remain visible to the ordinary scheduler and other groups.
    stopEscalation(group, attempt, describeFailReason(failure));
    return;
  }
  if (
    failure.kind !== 'network' ||
    networkFailuresInRow(group, attempt.stepIndex) < NETWORK_FAILURE_LIMIT
  ) {
    if (recoverableUnitFailure(m, group, attempt, failure)) return;
  }
  // A resumed task may already have written. Only the separately proven
  // pre-task refusal path may authorize a hidden replacement process.
  if (attempt.resumeSession && continuationApplies(m.state, group, attempt.stepId)) {
    failGroup(m, group, failure);
    return;
  }
  const step = stepsOf(m.state.run, group)[attempt.stepIndex];
  const specialist = specialistOfStep(
    m.state.run,
    group,
    step ?? { specialist: attempt.specialist },
  );
  const chain = specialist?.runtimeChain
    ? m.state.run.config.chains.find((c) => c.slug === specialist.runtimeChain)
    : undefined;
  if (failure.kind === 'network' && !isRepairGroup(group)) {
    // The network is to blame, not the runtime: the same item of the chain tries again.
    if (networkFailuresInRow(group, attempt.stepIndex) >= NETWORK_FAILURE_LIMIT) {
      failGroup(m, group, failure);
      return;
    }
    waitForLimit(group, attempt, true);
    return;
  }
  const holds = limitHolds([m.state], m.now);
  if (
    isFailoverError(failure.kind) &&
    hasNextChainItem(chain, group.attempts, attempt.stepIndex, holds, m.state.run.provider)
  ) {
    group.status = 'queued';
    group.pending = freshPending(attempt.stepIndex);
    return;
  }
  const roundHadLimit = group.attempts.some(
    (a) =>
      a.stepIndex === attempt.stepIndex &&
      a.round === attempt.round &&
      a.reason?.kind === 'usage_limit',
  );
  if (roundHadLimit && onLimit === 'wait' && !isRepairGroup(group)) {
    waitForLimit(group, attempt);
    return;
  }
  failGroup(m, group, failure);
}

export function attemptExited(m: Ctx, slug: string, seq: number, exit: AttemptExit): void {
  const group = groupOf(m, slug);
  if (deferUnitExit(group, seq, exit)) return;
  const exiting = group.attempts.find((item) => item.seq === seq);
  if (exiting?.awaitingExit) delete exiting.awaitingExit;
  const attempt = runningAttempt(group, seq);
  if (!attempt) {
    lateUsage(group, seq, exit);
    if (exiting && exit.writerTreeExited === true) {
      const question = outsideQuestion(m, group, exiting, exit.outsideChanges);
      if (question && stopPendingEscalation(group, 'outside_changes', seq))
        askHuman(group, exiting.stepIndex, question, null, 'request');
    }
    return;
  }
  attempt.finishedAt = m.now;
  if (exit.sessionId !== null) attempt.sessionId = exit.sessionId;
  if (
    !exit.failure &&
    exit.sessionId &&
    attempt.generation !== null &&
    (!attempt.resumeSession || exit.sessionId === attempt.resumeSession) &&
    attempt.input.decisionCount !== undefined
  ) {
    attempt.input.decisionDelivery = {
      generation: attempt.generation,
      count: attempt.input.decisionCount,
    };
  }
  attempt.usage = exit.usage ?? attempt.usage;
  recordExitEvidence(attempt, exit);
  if (finishSessionConflict(m, group, attempt)) return;
  if (attempt.reason?.kind === 'message') {
    continueAfterMessage(m, group, attempt, attempt.reason);
    return;
  }
  let current = exit;
  if (attempt.reason?.kind === 'paused') {
    if (attempt.report === null) {
      continueAfterPause(m, group, attempt);
      return;
    }
    // The report came before the stop: the exit failure is the stop itself.
    attempt.reason = null;
    current = { ...exit, failure: null };
  }
  if (current.resumeRefusedBeforeTask) {
    conversationRefused(m, slug, seq);
    return;
  }
  const failure = exitFailure(attempt, current);
  if (failure !== null) {
    return failAttempt(m, group, attempt, failure, current.onLimit ?? 'wait');
  }
  attempt.status = 'finished';
  reported(m, group, attempt, attempt.report as Report, current.outsideChanges);
}

/** The attempt ended with a report: commits, the check of outside changes, then the verdict. */
function reported(
  m: Ctx,
  group: Group,
  attempt: Attempt,
  report: Report,
  outsideChanges: string[],
): void {
  if (stageHandoff(m, group, attempt)) return;
  const point = actionPointOf(group);
  const commitsToRun = point === 'before_split' || point === 'after_split';
  if (report.verdict === 'done' && commitsToRun) {
    m.effects.push(commitEffect(m, group, attempt, report.summary));
  }
  if (report.verdict !== 'needs_human' && !isServiceGroup(group) && report.handoff !== 'accepted') {
    m.effects.push(commitEffect(m, group, attempt, report.summary));
  }
  const question = outsideQuestion(m, group, attempt, outsideChanges);
  if (question) {
    askHuman(group, attempt.stepIndex, question, null);
    if (report.handoff === 'accepted') group.pending!.deferredVerdict = attempt.seq;
    return;
  }
  verdictOf(m, group, attempt, report);
}

function outsideQuestion(m: Ctx, group: Group, attempt: Attempt, changes: string[]) {
  if (!changes.length || m.state.run.config.outsideChanges !== 'stop' || isRepairGroup(group))
    return null;
  return `Files in your working copy changed while step ${attemptStepLabel(m.state, group, attempt)} ran: ${changes.join(', ')}. The specialist, you or another program may have changed them; aip deliveries are not counted. Check your working copy and answer to continue.`;
}

export function commitSucceeded(
  m: Ctx,
  slug: string,
  seq: number,
  submission?: import('../types/unit-plan/model.ts').UnitSubmission,
  reviewHead?: string,
): void {
  acceptHandoff(m, slug, seq, (ctx, group, attempt) => {
    if (reviewHead && attempt.input.review?.protocol && attempt.report?.implementation)
      attempt.report.reviewHead = reviewHead;
    const managedStep = ctx.state.run.unitPlan?.stepId ?? ctx.state.run.singleUnit?.stepId;
    if (submission && attempt.stepId === managedStep)
      attempt.report!.submission = structuredClone(submission);
    reported(ctx, group, attempt, attempt.report!, attempt.outsideChanges);
  });
}

export function verdictOf(m: Ctx, group: Group, attempt: Attempt, report: Report): void {
  if (report.plan && report.verdict === 'done') installPlan(group, report.plan);
  if (
    report.verdict === 'done' &&
    report.handoff === 'accepted' &&
    group.unitPlan?.final?.status !== 'passed' &&
    advanceUnit(m, group, attempt)
  )
    return;
  if (isRepairGroup(group)) finishRepair(m, group, report);
  else if (isResolveGroup(group)) finishResolve(m, group, report);
  else if (isActionGroup(group)) finishAction(group, attempt, report);
  else if (report.verdict === 'done' && isMessageGroup(group)) {
    finishMessageGroup(m, group, report.summary);
  } else if (report.verdict === 'done' && isSplitGroup(group))
    finishSplit(m, group, attempt, report);
  else if (report.verdict === 'done') finishStep(m, group, attempt, report);
  else if (report.verdict === 'rejected') rejectedStep(m, group, attempt, report.feedback ?? '');
  else askFromReport(group, attempt, report);
}

function finishSplit(m: Ctx, split: Group, attempt: Attempt, report: Report): void {
  const proposal = attempt.proposal;
  if (!proposal || proposal.length === 0) {
    attempt.status = 'failed';
    attempt.reason = { kind: 'no_groups' };
    failGroup(m, split, { kind: 'no_groups' });
    return;
  }
  const slugs = groupSlugs(proposal.map((group) => group.title));
  m.state.groups = proposal.map((group, index) =>
    newGroup(slugs[index] ?? `group-${index + 1}`, group.title, group.task, index),
  );
  split.status = 'merged';
  split.pending = null;
  // The groups wait in `queued` for the actions after the split.
  enterPoint(m.state, 'after_split');
  // The commit comes before the groups start: their worktrees are created from the ref of the run.
  m.effects.push({
    kind: 'commit_split',
    run: m.state.run.id,
    stepId: attempt.stepId,
    summary: report.summary,
  });
}

/** The observer reported. A delivery repair is closed by the delivery that follows `done`. */
function finishRepair(m: Ctx, group: Group, report: Report): void {
  group.pending = null;
  const incident = m.state.run.repair.incident;
  const taken = incident ? [incident.key] : [];
  if (report.verdict === 'done') {
    group.status = 'merged';
    group.reason = null;
    if (m.state.run.pendingDelivery?.repair) {
      m.effects.push(...resolverDone(m.state));
      return;
    }
    closeRepair(m.state, { taken, refund: false });
    return;
  }
  const detail = (report.feedback ?? report.summary).trim();
  group.status = 'failed';
  group.reason = `observer reported ${report.verdict}${detail ? `: ${detail.split('\n')[0]}` : ''}`;
  if (m.state.run.pendingDelivery?.repair) {
    m.effects.push(
      ...finishDelivery(
        m.state,
        {
          kind: 'failed',
          message: `the observer reported ${report.verdict}${detail ? `: ${detail}` : ''}`,
        },
        m.now,
      ),
    );
    return;
  }
  closeRepair(m.state, { taken, refund: false });
}
