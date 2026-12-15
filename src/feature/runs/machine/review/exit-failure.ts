import type { Attempt, FailReason, Group } from '../../types/index.ts';
import type { AttemptExit } from '../events.ts';

/** A report received before the runtime hit its limit still counts as usual. */
export function exitFailure(attempt: Attempt, exit: AttemptExit): FailReason | null {
  const limited =
    (exit.failure?.kind === 'usage_limit' || exit.failure?.kind === 'network') &&
    attempt.report !== null;
  if (limited) return null;
  return exit.failure ?? (attempt.report === null ? { kind: 'no_report' } : null);
}

export function isFailoverError(kind: FailReason['kind']): boolean {
  return (
    kind === 'usage_limit' ||
    kind === 'runtime_not_found' ||
    kind === 'runtime_disabled' ||
    kind === 'spawn' ||
    kind === 'no_report'
  );
}

/** Network failures at the end of the attempts of the step, the last attempt included. */
export function networkFailuresInRow(group: Group, stepIndex: number): number {
  let count = 0;
  for (const attempt of [...group.attempts].reverse()) {
    if (attempt.stepIndex !== stepIndex || attempt.reason?.kind !== 'network') break;
    count += 1;
  }
  return count;
}
