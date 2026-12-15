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
import type { RunState } from '../../types/index.ts';

/** Roll back unacknowledged mutations, retaining effects owed to durable runs. */
export function saveScheduled(
  before: Map<RunState, RunState>,
  hasEffects: boolean,
  save: (state: RunState) => void,
): { saved: Set<RunState>; failure?: { error: unknown } } {
  const saved = new Set<RunState>();
  try {
    for (const [state, snapshot] of before) {
      if (hasEffects || JSON.stringify(snapshot) !== JSON.stringify(state)) {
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
