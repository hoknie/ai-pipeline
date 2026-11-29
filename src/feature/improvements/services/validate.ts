import { invalid } from '../../../platform/errors/index.ts';
import { canonical } from '../types/canonical.ts';
import type { Hypothesis, ImprovementEntity, ImprovementState } from '../types/index.ts';
import { validateCandidateProvenance } from './generation/snapshots.ts';

function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition) throw invalid('improvements.entity', message);
}

export function validateEntity(entity: ImprovementEntity, state: ImprovementState): void {
  requireValue(
    entity.id &&
      entity.improvementId === state.id &&
      entity.repository === state.repository &&
      entity.pipeline === state.pipeline,
    'Improvement entity scope mismatch',
  );
  requireValue(
    entity.rev === state.rev && entity.policyRevision === state.policyRevision,
    'Improvement entity revision mismatch',
  );
  requireValue(
    entity.sourceRootIds.length >= 2 &&
      new Set(entity.sourceRootIds).size === entity.sourceRootIds.length &&
      entity.sourceRootIds.every(Boolean),
    'Independent source roots required',
  );
  requireValue(
    Object.keys(entity.sourceVersions).length > 0 &&
      Object.values(entity.sourceVersions).every(Boolean),
    'Source versions required',
  );
  requireValue(
    !state.entities.some((item) => item.id === entity.id || item.kind === entity.kind),
    'Improvement entity already exists',
  );
  const problem = state.entities.find((item) => item.kind === 'problem');
  if (problem)
    requireValue(
      canonical(problem.sourceRootIds) === canonical(entity.sourceRootIds) &&
        canonical(problem.sourceVersions) === canonical(entity.sourceVersions),
      'Improvement source versions mismatch',
    );
  validatePredecessor(entity, state);
}

function validatePredecessor(entity: ImprovementEntity, state: ImprovementState): void {
  const has = (kind: ImprovementEntity['kind'], id: string) =>
    state.entities.some((item) => item.kind === kind && item.id === id);
  switch (entity.kind) {
    case 'problem':
      requireValue(
        entity.patternKey && entity.factRefs.length > 0 && entity.factRefs.every(Boolean),
        'Problem evidence required',
      );
      break;
    case 'hypothesis':
      requireValue(
        has('problem', entity.problemId) && entity.expectedSignal,
        'Problem and expected signal required',
      );
      validateHypothesis(entity, state);
      break;
    case 'candidate': {
      requireValue(
        has('hypothesis', entity.hypothesisId) &&
          entity.baseDigest &&
          entity.resultDigest &&
          typeof entity.baseSnapshot === 'string' &&
          entity.baseSnapshot.trim().length > 0 &&
          typeof entity.resultSnapshot === 'string' &&
          entity.resultSnapshot.trim().length > 0 &&
          entity.diff,
        'Candidate snapshots and hypothesis required',
      );
      const hypothesis = state.entities.find(
        (item) => item.kind === 'hypothesis' && item.id === entity.hypothesisId,
      );
      if (hypothesis?.kind === 'hypothesis') validateCandidateProvenance(entity, hypothesis);
      break;
    }
    case 'experiment':
      requireValue(
        has('candidate', entity.candidateId) &&
          entity.sourceRootIds.includes(entity.sourceRootId) &&
          entity.runExperimentId &&
          entity.admissionId,
        'Experiment source and admission required',
      );
      break;
    case 'proposal':
      requireValue(
        has('experiment', entity.experimentId) &&
          entity.recommendation === 'positive' &&
          entity.comparisonRef,
        'Positive experiment comparison required',
      );
      break;
    case 'decision': {
      const candidate = state.entities.find((item) => item.kind === 'candidate');
      requireValue(
        has('proposal', entity.proposalId) &&
          entity.actor &&
          Number.isFinite(entity.at) &&
          candidate?.resultDigest === entity.shownDigest &&
          entity.shownRevision === state.rev - 1,
        'Decision must identify the shown candidate and revision',
      );
      break;
    }
  }
}

function validateHypothesis(entity: Hypothesis, state: ImprovementState): void {
  const problem = state.entities.find((item) => item.kind === 'problem');
  const text = (value: unknown, max = 256) =>
    typeof value === 'string' && value.trim().length > 0 && value.length <= max;
  requireValue(
    text(entity.hypothesis, 4000) &&
      text(entity.expectedSignal, 4000) &&
      text(entity.patternId) &&
      entity.patternId === problem?.patternKey &&
      entity.target?.pipeline === state.pipeline &&
      text(entity.target?.step) &&
      ['additional_prompt', 'skill_reference'].includes(entity.target?.changeKind ?? '') &&
      ['review_return', 'rejection', 'apply_conflict', 'attempt_limit'].includes(
        entity.predictedSignal?.code ?? '',
      ) &&
      ['increase', 'decrease'].includes(entity.predictedSignal?.direction ?? ''),
    'Structured hypothesis, target and predicted signal required',
  );
  requireValue(
    entity.evidenceRootIds === undefined ||
      (Array.isArray(entity.evidenceRootIds) &&
        entity.evidenceRootIds.length >= 2 &&
        new Set(entity.evidenceRootIds).size === entity.evidenceRootIds.length &&
        entity.evidenceRootIds.every((root) => entity.sourceRootIds.includes(root))),
    'Hypothesis evidence roots must be an independent subset of problem roots',
  );
  requireValue(
    Array.isArray(entity.sourceIds) &&
      entity.sourceIds.length >= 2 &&
      entity.sourceIds.length <= 100 &&
      new Set(entity.sourceIds).size === entity.sourceIds.length &&
      entity.sourceIds.every((id) => text(id) && problem?.factRefs.includes(id)),
    'Hypothesis must reference independent problem evidence',
  );
}
