import {
  type Attempt,
  type DispatchLimit,
  type Group,
  type RunState,
  COMMAND_RUNTIME,
  actionOf,
  buildInput,
  REPOSITORY_LIMIT,
  type SelectedRuntime,
  deliveryCheckActive,
  specialistOfStep,
  stepsOf,
  allGroups,
  limitHolds,
  reviewAssignment,
} from '../types/index.ts';
import { keepsConversation } from '../../swarm-config/types/index.ts';
import { OFF_NETWORK, type NetworkSnapshot } from '../../network/types/index.ts';
import type { Ctx, Effect } from './events.ts';
import { isCommandAction, planDispatch } from './issuance/plan.ts';
import { admitUnit } from './unit/admission.ts';
import { checkContinuationBudget, continuationApplies, unitExitPending } from './unit/budget.ts';
import { explainFreshUnitConversation } from './unit/conversation.ts';
import { checkProgressRecovery } from './observations/apply-decision.ts';
import { pendingEscalation } from '../types/unit/resolve-escalation.ts';

export function dispatch(
  states: RunState[],
  now: number,
  network: NetworkSnapshot = OFF_NETWORK,
  limit: DispatchLimit = REPOSITORY_LIMIT,
  blockedRuns: ReadonlySet<string> = new Set(),
): Effect[] {
  const holds = limitHolds(states, now);
  for (const state of states) {
    for (const group of allGroups(state)) {
      repairReviewTarget(state, group);
      if (!state.run.hold && group.status === 'queued')
        checkProgressRecovery(state, group, now, holds);
      if (state.run.hold === null && group.status === 'queued' && group.pending)
        checkContinuationBudget(state, group, now);
    }
  }
  const plan = planDispatch(states, now, network, limit, blockedRuns);
  const ready = plan.start.filter(({ state, group }) => !unitExitPending(state, group));
  const started = ready.map(({ state, group, selected }) => {
    const attempt = isCommandAction(state, group)
      ? startCommand(state, group, now)
      : startAttempt(state, group, now, selected);
    return {
      kind: attempt.runtime === COMMAND_RUNTIME ? 'run_action' : 'start_attempt',
      run: state.run.id,
      group: group.slug,
      seq: attempt.seq,
    } as const;
  });
  const failed = plan.fail
    .filter(({ state, group }) => !unitExitPending(state, group))
    .map(({ state, group, reason }) => ({
      kind: 'provider_unavailable' as const,
      run: state.run.id,
      group: group.slug,
      reason,
    }));
  return [...started, ...failed];
}

/** Old snapshots and manual retries must not review an already consumed or unproven revision. */
function repairReviewTarget(state: RunState, group: Group): void {
  const pending = group.pending;
  if (group.status !== 'queued' || !pending) return;
  const assignment = reviewAssignment(state.run, group, pending);
  if (assignment?.audit?.stage === 'design') {
    if (assignment.role === 'implementation') {
      const stepIndex = stepsOf(state.run, group).findIndex(
        (s) => s.id === assignment.reviewerStep,
      );
      if (stepIndex >= 0)
        group.pending = { ...pending, stepIndex, resume: false, managedResume: false };
    }
    return;
  }
  if (assignment?.role !== 'review' || assignment.revision?.implementationSeq !== undefined) return;
  const stepIndex = stepsOf(state.run, group).findIndex(
    (step) => step.id === assignment.revision?.implementationStep,
  );
  if (stepIndex >= 0) group.pending = { ...pending, stepIndex, managedResume: true };
}

/** The attempt of a command action: no specialist, no session; the daemon runs `run`. */
function startCommand(state: RunState, group: Group, now: number): Attempt {
  const action = actionOf(state.run, group);
  const pending = group.pending;
  if (!action || action.run === null || pending === null) {
    throw new Error(`group ${group.slug} has no command to run`);
  }
  const step = stepsOf(state.run, group)[0];
  const stepId = step?.id ?? action.id;
  const previous = group.attempts.filter((attempt) => attempt.stepId === stepId);
  const attempt: Attempt = {
    unspawnedPending: { ...pending },
    seq: (group.attempts.at(-1)?.seq ?? 0) + 1,
    stepId,
    stepIndex: 0,
    round: previous.length + 1,
    specialist: action.id,
    runtime: COMMAND_RUNTIME,
    model: null,
    generation: null,
    status: 'running',
    input: {
      prompt: action.run,
      groupTitle: group.title,
      stepId,
      specialistName: action.name ?? action.id,
      skills: [],
      previous: [],
      feedback: null,
      humanAnswer: null,
      decisions: [],
    },
    resumeSession: null,
    sessionId: null,
    report: null,
    reason: null,
    startedAt: now,
    finishedAt: null,
    usage: null,
    proposal: null,
    denials: [],
    outsideChanges: [],
    outsideChangesUnknown: true,
  };
  group.attempts.push(attempt);
  group.status = 'running';
  group.pending = null;
  return attempt;
}

/** Starts the attempt on the runtime and model the plan chose, so the pool it counted is the pool it takes. */
function canResume(managed: boolean | undefined, last?: Attempt) {
  return managed === true && last?.input.review?.audit?.stage !== 'design';
}

function runtimeFields({
  runtime,
  model,
  variant,
  reasoningEffort,
  chainIndex,
  provider,
}: SelectedRuntime) {
  return {
    runtime,
    model,
    ...(variant !== undefined ? { variant } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(chainIndex != null ? { chainIndex } : {}),
    ...(provider !== undefined ? { provider } : {}),
  };
}

function startAttempt(
  state: RunState,
  group: Group,
  now: number,
  selected: SelectedRuntime | undefined,
): Attempt {
  const pending = group.pending;
  if (pending === null) throw new Error(`group ${group.slug} has nothing to start`);
  const step = stepsOf(state.run, group)[pending.stepIndex];
  if (!step) throw new Error(`step ${pending.stepIndex} does not exist`);
  const grant = pendingEscalation(state.run, group);
  if (grant && 'reason' in grant) throw new Error(grant.reason);
  const specialist = grant?.specialist ?? specialistOfStep(state.run, group, step);
  if (!specialist) throw new Error(`specialist ${step.specialist} does not exist`);
  const previousOfStep = group.attempts.filter((attempt) => attempt.stepId === step.id);
  if (!selected) throw new Error(`group ${group.slug} has no runtime chosen`);
  const seq = (group.attempts.at(-1)?.seq ?? 0) + 1;
  const review = reviewAssignment(state.run, group, pending);
  const repair =
    review?.role === 'implementation' &&
    review.findings.length > 0 &&
    (selected.runtime === 'pi' || !!review.protocol);
  const { generation, resumeSession } = conversationOf(
    previousOfStep,
    !grant &&
      (pending.resume || (!repair && canResume(pending.managedResume, previousOfStep.at(-1)))),
    selected,
    seq,
    specialist.slug,
    review !== undefined || continuationApplies(state, group),
  );
  explainFreshUnitConversation(
    state,
    group,
    previousOfStep.at(-1),
    selected,
    specialist.slug,
    pending.resume || pending.managedResume === true,
    resumeSession,
  );
  const input = buildInput(
    state.run,
    group,
    pending,
    resumeSession ? previousOfStep.at(-1) : undefined,
    { originalTask: state.split?.task ?? group.task, generation, specialist, review },
  );
  const attempt: Attempt = {
    unspawnedPending: { ...pending },
    seq,
    stepId: step.id,
    stepIndex: pending.stepIndex,
    round: previousOfStep.length + 1,
    specialist: specialist.slug,
    ...runtimeFields(selected),
    generation,
    status: 'running',
    input,
    ...(input.review ? { awaitingExit: true } : {}),
    outsideChangesUnknown: true,
    resumeSession,
    sessionId: null,
    report: null,
    reason: null,
    startedAt: now,
    finishedAt: null,
    usage: null,
    proposal: null,
    denials: [],
    outsideChanges: [],
  };
  admitUnit(state, group, attempt);
  group.attempts.push(attempt);
  group.status = 'running';
  group.pending = null;
  return attempt;
}

/** Starts the merge of the oldest merged-ready group unless one is in flight or a check is active. */
export function startNextMerge(m: Ctx): void {
  if (m.state.groups.some((group) => group.mergeInFlight)) return;
  if (deliveryCheckActive(m.state)) return;
  const next = m.state.groups
    .filter(
      (group) =>
        group.status === 'merging' &&
        !group.singleUnit?.admissions.some((admission) => !admission.exited),
    )
    .sort((left, right) => (left.mergeSeq ?? 0) - (right.mergeSeq ?? 0))[0];
  if (!next) return;
  next.mergeInFlight = true;
  m.effects.push({
    kind: 'merge',
    run: m.state.run.id,
    group: next.slug,
    updateOnConflict: next.updateOnConflict,
  });
}

/**
 * The conversation of a new attempt. A CLI with its own history inherits the generation and the exact
 * session of the last attempt of the step only on a resume on the same runtime; otherwise the attempt
 * opens a generation of its own (`seq`), so no id or private state crosses a runtime or a retry.
 * The other runtimes keep `generation = null` and the session of any earlier attempt. When the chosen
 * item belongs to a provider, only attempts of the same provider are reused: a session never crosses
 * a provider, even on the same runtime.
 */
function conversationOf(
  previousOfStep: Attempt[],
  resume: boolean,
  selected: SelectedRuntime,
  seq: number,
  specialist: string,
  managed: boolean,
): { generation: number | null; resumeSession: string | null } {
  const { runtime } = selected;
  const sessionOf = (attempt: Attempt): string | null => attempt.sessionId ?? attempt.resumeSession;
  const last = previousOfStep.at(-1);
  const compatible =
    last &&
    last.specialist === specialist &&
    last.runtime === runtime &&
    last.model === selected.model &&
    last.provider === selected.provider &&
    last.variant === selected.variant &&
    last.reasoningEffort === selected.reasoningEffort &&
    sessionOf(last) !== null;
  if (keepsConversation(runtime) || (managed && (runtime === 'claude' || runtime === 'opencode'))) {
    if (resume && compatible && last.generation != null) {
      return { generation: last.generation, resumeSession: sessionOf(last) };
    }
    return { generation: seq, resumeSession: null };
  }
  // No verified private state for these adapters: managed rounds must get a full fresh input.
  return {
    generation: null,
    resumeSession: resume && compatible && !managed ? sessionOf(last) : null,
  };
}
