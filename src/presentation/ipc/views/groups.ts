import { suggestPatterns } from '../../../feature/agents/types/index.ts';
import { providerName } from '../../../feature/swarm-config/types/index.ts';
import {
  type Attempt,
  type Group,
  type RunState,
  activeManagedStep,
  actionPointOf,
  attemptStepLabel,
  attemptVerdict,
  describeFailReason,
  groupRef,
  groupUsage,
  isServiceGroup,
  isSplitGroup,
  historicalVerificationChecks,
  singleUnitView,
  singleUnitScope,
  currentVerificationScope,
} from '../../../feature/runs/types/index.ts';
import type { AttemptDecision, AttemptView, GroupView } from '../contract/responses/groups.ts';
import type { DiffStat, WaitLookup } from '../contract/responses/runs.ts';
import { implementationContinuationView } from './recovery/implementation.ts';
import { groupUnitPlanView } from './unit-plan/groups.ts';
import {
  NO_WAITS,
  displayStatus,
  duration,
  groupHold,
  groupLimitUntil,
  legacyOutsideChanges,
  serviceStatus,
} from './rows.ts';

/**
 * The answer given to the question of an attempt: a decision that records the number of the
 * asking attempt belongs to that attempt; decisions without a number (older runs) are matched
 * by order — the N-th one of a step to the N-th needs_human attempt of that step not claimed
 * by a numbered decision.
 */
function attemptDecision(group: Group, attempt: Attempt): AttemptDecision | null {
  const numbered = group.decisions.find((d) => d.attemptSeq === attempt.seq);
  if (numbered) {
    return { question: numbered.question, answer: numbered.answer, by: numbered.by };
  }
  if (attempt.status !== 'finished' || attempt.report?.verdict !== 'needs_human') return null;
  const claimed = new Set(group.decisions.map((d) => d.attemptSeq));
  const asked = group.attempts.filter(
    (candidate) =>
      candidate.stepId === attempt.stepId &&
      candidate.status === 'finished' &&
      candidate.report?.verdict === 'needs_human' &&
      !claimed.has(candidate.seq),
  );
  const decision = group.decisions.filter(
    (d) => d.stepId === attempt.stepId && d.attemptSeq === undefined,
  )[asked.indexOf(attempt)];
  return decision
    ? { question: decision.question, answer: decision.answer, by: decision.by }
    : null;
}

/** `{ [key]: name }` when the configuration of the run names the provider, else nothing. */
function nameOf<K extends string>(
  key: K,
  state: RunState,
  slug: string | undefined,
): { [P in K]?: string } {
  const name = slug === undefined ? null : providerName(state.run.config, slug);
  return (name === null ? {} : { [key]: name }) as { [P in K]?: string };
}

/** Missing admission suppresses evidence, not the authorized historical group read. */
function resolvedAttemptChecks(state: RunState, group: Group, attempt: Attempt) {
  const targetsUnit =
    state.run.singleUnit?.stepId === attempt.stepId || group.singleUnit?.stepId === attempt.stepId;
  if (targetsUnit && !singleUnitScope(state, group, attempt)) return [];
  return historicalVerificationChecks(
    state.run.id,
    group.slug,
    attempt,
    state.verificationReceipts ?? [],
    attempt.input.review?.verification
      ? currentVerificationScope(state, group, attempt)
      : undefined,
  );
}

export function attemptView(
  state: RunState,
  group: Group,
  attempt: Attempt,
  now: number,
  allowCommands: readonly string[] = [],
): AttemptView {
  const resolvedChecks = resolvedAttemptChecks(state, group, attempt);
  return {
    ...(resolvedChecks ? { resolvedChecks } : {}),
    seq: attempt.seq,
    stepId: attempt.stepId,
    stepName: attemptStepLabel(state, group, attempt),
    round: attempt.round,
    specialist: attempt.specialist,
    runtime: attempt.runtime,
    model: attempt.model,
    ...(attempt.provider !== undefined ? { provider: attempt.provider } : {}),
    ...nameOf('providerName', state, attempt.provider),
    ...nameOf('requestedProviderName', state, attempt.requestedProvider),
    ...(attempt.requestedProvider !== undefined
      ? { requestedProvider: attempt.requestedProvider }
      : {}),
    status: attempt.status,
    verdict: attemptVerdict(attempt),
    summary: attempt.report?.summary ?? null,
    feedback: attempt.report?.feedback ?? null,
    ...(attempt.report?.review ? { review: structuredClone(attempt.report.review) } : {}),
    ...(attempt.report?.implementation
      ? { implementation: structuredClone(attempt.report.implementation) }
      : {}),
    ...(attempt.report?.strategy ? { strategy: structuredClone(attempt.report.strategy) } : {}),
    ...(attempt.report?.source === 'reply' ? { reportSource: 'reply' as const } : {}),
    decision: attemptDecision(group, attempt),
    reason: attempt.reason ? describeFailReason(attempt.reason) : null,
    startedAt: attempt.startedAt,
    durationMs: duration(attempt.startedAt, attempt.finishedAt, now),
    usage: attempt.usage,
    denials: attempt.denials.map((denial) => ({
      tool: denial.tool,
      command: denial.command,
      suggestions: denial.command === null ? [] : suggestPatterns(denial.command, allowCommands),
    })),
    outsideChanges: [...attempt.outsideChanges],
    message: attempt.input.message ? { ...attempt.input.message } : null,
    interrupting:
      attempt.status === 'running' &&
      (attempt.reason?.kind === 'message' || attempt.reason?.kind === 'paused'),
  };
}

function allowCommandsOf(state: RunState, specialist: string): string[] {
  return (
    state.run.config.specialists.find((candidate) => candidate.slug === specialist)
      ?.allowCommands ?? []
  );
}

export function permissionHints(attempts: AttemptView[]): string[] {
  const hints = new Set<string>();
  for (const attempt of attempts) {
    for (const denial of attempt.denials) {
      for (const suggestion of denial.suggestions) {
        if (suggestion.pattern !== null) hints.add(suggestion.pattern);
      }
    }
  }
  return [...hints];
}

export function groupView(
  state: RunState,
  group: Group,
  worktree: string,
  log: { seq: number; lines: string[] } | null,
  now: number,
  diff: DiffStat | null = null,
  waits: WaitLookup = NO_WAITS,
  unitVisible = true,
): GroupView {
  const wait = group.status === 'queued' ? waits(state.run.id, group.slug) : null;
  const legacy = legacyOutsideChanges(group);
  const singleUnit = unitVisible ? singleUnitView(group) : undefined;
  const unitPlan = unitVisible ? groupUnitPlanView(state, group) : undefined;
  const continuation = unitVisible ? implementationContinuationView(state, group) : undefined;
  const managedCancelStep = activeManagedStep(state, group);
  const attempts = group.attempts.map((attempt) => {
    const view = attemptView(
      state,
      group,
      attempt,
      now,
      allowCommandsOf(state, attempt.specialist),
    );
    const restored = legacy.outside.get(attempt.seq);
    return restored ? { ...view, outsideChanges: restored } : view;
  });
  return {
    runId: state.run.id,
    ...(state.groups.includes(group) && (state.run.unitPlan || state.run.singleUnit)
      ? { cancelRoute: managedCancelStep ? 'operator' : 'legacy' }
      : {}),
    ...(managedCancelStep ? { managedCancelStep } : {}),
    ...(singleUnit ? { singleUnit } : {}),
    ...(unitPlan ? { unitPlan } : {}),
    ...(continuation ? { implementationContinuation: continuation } : {}),
    slug: group.slug,
    title: group.title,
    task: group.task,
    status: displayStatus(
      isServiceGroup(group) ? serviceStatus(group) : group.status,
      wait,
      groupHold(state, group),
    ),
    wait: groupHold(state, group) === null ? wait : null,
    branch:
      isSplitGroup(group) || actionPointOf(group) !== undefined
        ? state.run.branch
        : groupRef(state.run, group.slug),
    worktree,
    question: group.question,
    questions: group.questions,
    humanOnly: group.humanOnly,
    decisions: group.decisions.map((decision) => ({ ...decision })),
    reason: group.reason,
    limitUntil: groupLimitUntil(group),
    warnings: legacy.warnings,
    conflictFiles: [...group.conflictFiles],
    delivery: {
      ...group.delivery,
      files: [...group.delivery.files],
      conflicts: [...group.delivery.conflicts],
      userEdits: [...group.delivery.userEdits],
    },
    usage: groupUsage(group),
    diff,
    attempts,
    permissionHints: permissionHints(attempts),
    log,
  };
}
