import { createHash } from 'node:crypto';
import type { Candidate, Hypothesis } from '../../types/entities.ts';
import type { GenerationIntent } from '../../types/generation-intent.ts';
import type { ImprovementState } from '../../types/state.ts';
import { buildCandidateSnapshots } from './snapshots.ts';

export function buildGeneratedCandidate(
  state: ImprovementState,
  hypothesis: Hypothesis,
  intent: GenerationIntent,
  result: string,
  operation: NonNullable<Candidate['provenance']>['operation'],
  model: string,
): Candidate {
  return {
    repository: hypothesis.repository,
    pipeline: hypothesis.pipeline,
    improvementId: hypothesis.improvementId,
    sourceVersions: hypothesis.sourceVersions,
    sourceRootIds: hypothesis.sourceRootIds,
    kind: 'candidate',
    id: `candidate:${createHash('sha256').update(intent.id).digest('hex')}`,
    hypothesisId: hypothesis.id,
    rev: state.rev + 1,
    policyRevision: intent.policyRevision,
    ...buildCandidateSnapshots(intent.base.snapshot, result),
    provenance: {
      operation,
      target: hypothesis.target!,
      baselineVersions: { ...hypothesis.sourceVersions, harness: intent.base.version },
      evidence: hypothesis.sourceIds!,
      expectedSignal: hypothesis.expectedSignal,
      generator: {
        id: intent.id,
        model,
        attempt: 1,
        schemaVersion: 1,
        policyRevision: intent.policyRevision,
      },
      previousDecisions: intent.previousDecisions ?? [],
    },
  };
}
