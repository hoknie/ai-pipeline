import type { GenerationRepository } from '../../repositories/generation.ts';
import type { Hypothesis } from '../../types/entities.ts';
import { canonical } from '../../types/canonical.ts';
import type { GenerationOperation } from '../../types/generation.ts';
import { PublicationFailure } from './publication-failure.ts';

export const suppressionOperation = (hypothesis: Hypothesis, operation: unknown) =>
  canonical({ target: hypothesis.target, operation });

/** Refusal identity survives prose, base hash and hypothesis id changes. */
export function candidateSuppression(
  repository: GenerationRepository,
  hypothesis: Hypothesis,
  threshold: number,
  operation?: GenerationOperation,
) {
  try {
    return readSuppression(repository, hypothesis, threshold, operation);
  } catch (error) {
    // Synchronizing historical decisions is storage work, not evidence that the
    // current operation is invalid. Preserve its intent and any paid response.
    throw new PublicationFailure(error);
  }
}

function readSuppression(
  repository: GenerationRepository,
  hypothesis: Hypothesis,
  threshold: number,
  operation?: GenerationOperation,
) {
  for (const state of repository.rejected()) {
    const old = state.entities.find((entity) => entity.kind === 'hypothesis');
    const candidate = state.entities.find((entity) => entity.kind === 'candidate');
    const decision = state.entities.find((entity) => entity.kind === 'decision');
    if (!old?.patternId || !candidate || !decision) continue;
    repository.writeSuppression(
      decision.id,
      canonical([state.repository, state.pipeline]),
      old.patternId,
      suppressionOperation(old, candidate.provenance?.operation ?? candidate.diff),
      old.evidenceRootIds ?? old.sourceRootIds,
    );
  }
  const decisions = repository.suppressions(
    canonical([hypothesis.repository, hypothesis.pipeline]),
    hypothesis.patternId!,
    operation && suppressionOperation(hypothesis, operation),
  );
  const used = new Set(decisions.flatMap((decision) => decision.roots));
  return {
    previousDecisions: decisions.map((decision) => decision.decision_id),
    blocked:
      decisions.length > 0 &&
      (hypothesis.evidenceRootIds ?? []).filter((root) => !used.has(root)).length < threshold,
  };
}
