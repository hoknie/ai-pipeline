import type { Attempt, FailReason } from '../../types/index.ts';
import type { AttemptExit } from '../events.ts';

/** A report received before the runtime hit its limit still counts as usual. */
export function exitFailure(attempt: Attempt, exit: AttemptExit): FailReason | null {
  const limited =
    (exit.failure?.kind === 'usage_limit' || exit.failure?.kind === 'network') &&
    attempt.report !== null;
  if (limited) return null;
  return exit.failure ?? (attempt.report === null ? { kind: 'no_report' } : null);
}
