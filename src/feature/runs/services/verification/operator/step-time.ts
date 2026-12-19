import { isTerminal, type Attempt, type Group, type RunState } from '../../../types/index.ts';

function wallTime(
  attempt: Attempt | undefined,
  now: number,
  live?: { group: Group; phase: string },
) {
  if (!attempt) return null;
  // The history of an attempt never owns the queue or pauses of the step that follows it.
  const start = live
    ? live.group.attempts.find((candidate) => candidate.stepId === attempt.stepId)?.startedAt
    : attempt.startedAt;
  // Neither a legacy completion nor a legacy terminal group may borrow the writer's exit.
  const end = live
    ? live.phase === 'complete'
      ? attempt.report?.managedStepCompletedAt
      : isTerminal(live.group.status)
        ? live.group.managedTerminalAt
        : now
    : (attempt.finishedAt ?? (attempt.status === 'running' ? now : null));
  if (start == null || end == null || !Number.isFinite(start) || !Number.isFinite(end)) return null;
  return end >= start ? end - start : null;
}

export function stepTime(
  state: RunState,
  attempt: Attempt | undefined,
  now: number,
  live?: { group: Group; phase: string },
) {
  const obs = state.run.progressObservations ? attempt?.observations : undefined;
  return {
    wallMs: wallTime(attempt, now, live),
    activeMs: obs?.durations.process ?? null,
    // The observation's `wait` span is not an operator pause interval.
    queueMs: obs?.durations.queue ?? null,
    pausedMs: null,
    inputTokens: obs?.activity.input_tokens ?? null,
    outputTokens: obs?.activity.output_tokens ?? null,
  };
}
