import { findGroup, type RunState } from '../../../types/index.ts';
import type { ObservationCapabilities } from '../../../../agents/types/index.ts';
import type { EffectDependencies, Prepared } from '../context.ts';
import { observationEmitter } from './emit.ts';

const preparing = new WeakMap<RunState, Map<string, ReturnType<typeof observationEmitter>>>();

/** Queue ends and preparation starts before asynchronous registry lookup. */
export function observeAdmission(
  deps: EffectDependencies,
  state: RunState,
  group: string,
  seq: number,
): void {
  prepareObservation(deps, state, group, seq);
}

/** A deferred attempt can prepare again, but never leaves a span open while waiting. */
export function prepareObservation(
  deps: EffectDependencies,
  state: Prepared['state'],
  group: string,
  seq: number,
): void {
  if (state.run.progressObservations?.v !== 1) return;
  const attempt = findGroup(state, group)?.attempts.find((item) => item.seq === seq);
  const owner = `${group}\u0000${seq}`;
  const active = preparing.get(state) ?? new Map();
  if (!attempt || active.has(owner)) return;
  const observed = observationEmitter(deps, state, { run: state.run.id, group, seq });
  active.set(owner, observed);
  preparing.set(state, active);
  observed.boundary('prepare', 'begin');
}

/** Shared by successful launch, failed preparation and abandoned asynchronous preparation. */
export function failedPreparation(
  _deps: EffectDependencies,
  state: Prepared['state'],
  key: Prepared['key'],
  capabilities?: ObservationCapabilities,
): void {
  const owner = `${key.group}\u0000${key.seq}`;
  const active = preparing.get(state);
  if (!active) return;
  const observed = active.get(owner);
  if (!observed) return;
  active.delete(owner);
  if (active.size === 0) preparing.delete(state);
  observed.boundary('prepare', 'end', undefined, capabilities);
}
