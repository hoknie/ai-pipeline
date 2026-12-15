import { allGroups, type RunState } from '../../types/index.ts';
import type { Event } from '../../machine/index.ts';
import type { RunsPublishPort } from '../../ports/index.ts';
import { publishDurable } from './publication.ts';

/** Evidence and receipts share the same atomic write; restore both on failure. */
export function observationRollback(state: RunState): () => void {
  const before = state.run.progressObservations
    ? allGroups(state).flatMap((group) =>
        group.attempts.map((attempt) => ({
          attempt,
          observations: structuredClone(attempt.observations),
          decision: structuredClone(attempt.progressDecision),
        })),
      )
    : [];
  return () => {
    for (const { attempt, observations, decision } of before) {
      attempt.observations = observations;
      if (decision) attempt.progressDecision = decision;
      else delete attempt.progressDecision;
    }
  };
}

/** Reader publication only: observations never notify controlling subscribers. */
export function publishObservation(
  state: RunState,
  event: Event,
  publish: RunsPublishPort,
): boolean {
  if (event.kind !== 'attempt_observation') return false;
  publishDurable([() => publish.runSaved(state)]);
  return true;
}
