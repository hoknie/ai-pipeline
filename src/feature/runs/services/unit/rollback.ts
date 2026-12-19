import type { Event } from '../../machine/index.ts';
import type { RunState } from '../../types/index.ts';

// Preserve the whole boundary, not just the timestamp, if writing a terminal edge or reopening fails.
const managedBoundaryEvents = new Set<Event['kind']>([
  'answer',
  'attempt_exited',
  'cancel',
  'commit_failed',
  'commit_succeeded',
  'conversation_refused',
  'hold',
  'interrupted',
  'merge_finished',
  'provider_unavailable',
  'retry',
  'timed_out',
  'unit_final_finished',
  'unit_writer_exited',
  'variant_set',
]);

export function terminalRollbackSnapshot(state: RunState, event: Event, operator: boolean) {
  const managedTerminal =
    (state.run.singleUnit || state.run.unitPlan) &&
    (managedBoundaryEvents.has(event.kind) ||
      (event.kind === 'verification_finished' &&
        state.run.implementationProgress?.mode === 'enforce'));
  return operator || managedTerminal ? structuredClone(state) : undefined;
}

/** Restore a rejected durable transition without invalidating effect-held group/attempt refs. */
export function restoreState(target: object, snapshot: object): void {
  const current = target as Record<string, unknown>;
  const saved = snapshot as Record<string, unknown>;
  for (const key of Object.keys(current)) if (!Object.hasOwn(saved, key)) delete current[key];
  for (const [key, value] of Object.entries(saved)) {
    const before = current[key];
    if (
      value &&
      typeof value === 'object' &&
      before &&
      typeof before === 'object' &&
      Array.isArray(value) === Array.isArray(before)
    ) {
      restoreState(before, value);
    } else current[key] = value;
  }
  if (Array.isArray(target) && Array.isArray(snapshot)) target.length = snapshot.length;
}
/** Roll back unacknowledged mutations, retaining effects owed to durable runs. */
export function saveScheduled(
  before: Map<RunState, RunState>,
  effectOwners: ReadonlySet<string>,
  save: (state: RunState) => void,
): { saved: Set<RunState>; failure?: { error: unknown } } {
  const saved = new Set<RunState>();
  try {
    for (const [state, snapshot] of before) {
      if (effectOwners.has(state.run.id) || JSON.stringify(snapshot) !== JSON.stringify(state)) {
        save(state);
        saved.add(state);
      }
      before.delete(state);
    }
  } catch (error) {
    for (const [state, snapshot] of before) restoreState(state, snapshot);
    return { saved, failure: { error } };
  }
  return { saved };
}
