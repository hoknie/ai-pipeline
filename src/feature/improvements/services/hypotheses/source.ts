import { createHash } from 'node:crypto';
import type { Problem } from '../../types/entities.ts';
import type { DetectionClaim, TerminalFact } from '../../types/detection.ts';
import type { ImprovementStateService } from '../state.ts';
import type { DetectionService } from '../detection.ts';
import { analysisSourceChanged } from '../analysis-guards.ts';

export function citedRoots(facts: TerminalFact[], sourceIds: string[]): string[] {
  return [
    ...new Set(facts.filter((fact) => sourceIds.includes(fact.id)).map((fact) => fact.rootId)),
  ].sort();
}

export function hypothesisProblem(
  id: string,
  claim: DetectionClaim,
  policyRevision: string,
  facts: TerminalFact[],
  sourceVersions: Record<string, string>,
): Problem {
  return {
    id: `${id}:problem`,
    kind: 'problem',
    improvementId: id,
    repository: claim.snapshot.repository,
    pipeline: claim.snapshot.pipeline,
    rev: 1,
    policyRevision,
    sourceVersions: { normalization: '1', ...sourceVersions },
    sourceRootIds: facts.map((fact) => fact.rootId).sort(),
    patternKey: createHash('sha256').update(claim.patternKey).digest('hex'),
    factRefs: facts.map((fact) => fact.id),
  };
}

/** A durable Problem never silently adopts new source versions on re-admission. */
export function markHypothesisSourceDrift(
  problem: Problem,
  claim: DetectionClaim,
  policyRevision: string,
  deps: {
    sourceVersions?: (scope: { repository: string; pipeline: string }) => Record<string, string>;
    state: ImprovementStateService;
    detection: DetectionService;
  },
): boolean {
  if (!analysisSourceChanged(problem, deps.sourceVersions)) return false;
  const current = deps.state.show({
    repository: problem.repository,
    id: problem.improvementId,
  }).state;
  const reason = { code: 'improvements.analysis_stale' };
  deps.state.record({
    ...current,
    policyRevision,
    expectedRevision: current.rev,
    eventId: `${current.id}:${current.rev + 1}`,
    event: { type: 'stale', reason },
  });
  deps.detection.updateClaim(claim.id, claim.status, { status: 'failed', reason: reason.code });
  return true;
}
