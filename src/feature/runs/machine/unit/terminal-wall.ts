import { isTerminal, type RunState } from '../../types/index.ts';

/** Close the live step at a committed group edge, not at an individual process exit. */
export function managedTerminalRecorder(state: RunState): ((now: number) => void) | undefined {
  const step = state.run.unitPlan?.stepId ?? state.run.singleUnit?.stepId;
  if (!step) return;
  const open = new Set(state.groups.filter((group) => !isTerminal(group.status)));
  return (now) => {
    for (const group of state.groups) {
      if (!isTerminal(group.status)) delete group.managedTerminalAt;
      else if (open.has(group) && group.attempts.some((attempt) => attempt.stepId === step))
        group.managedTerminalAt = now;
      // Repeated events, including startup recovery, must not invent a time for old rows.
    }
  };
}
