import type {
  ImprovementCommand,
  ImprovementEntity,
  ImprovementEvent,
  ImprovementState,
} from '../../../src/feature/improvements/types/index.ts';
import { buildCandidateSnapshots } from '../../../src/feature/improvements/services/generation/snapshots.ts';
import { generationMaterialization } from './generation-fixture.ts';

/** New submissions are executable and attributed; entity() retains historical records. */
export function executableCandidate(rev = 5) {
  const legacy = entity('candidate', rev) as Extract<ImprovementEntity, { kind: 'candidate' }>;
  const snapshots = generationMaterialization('old', {
    kind: 'additional_prompt',
    text: 'Check assertions',
  });
  return {
    ...legacy,
    ...buildCandidateSnapshots(snapshots.baseSnapshot, snapshots.resultSnapshot),
    provenance: {
      operation: { kind: 'additional_prompt' as const, text: 'Check assertions' },
      target: { pipeline: 'build', step: 'review', changeKind: 'additional_prompt' as const },
      baselineVersions: { config: 'v1' },
      evidence: ['fact', 'fact-b'],
      expectedSignal: 'fewer failures',
      generator: {
        id: 'generator',
        model: 'fake',
        schemaVersion: 1,
        attempt: 1,
        policyRevision: 'policy',
      },
    },
  };
}

export const scope = { repository: '/project', pipeline: 'build' };
export function entity(kind: ImprovementEntity['kind'], rev: number): ImprovementEntity {
  const common = {
    ...scope,
    improvementId: 'one',
    id: kind,
    rev,
    policyRevision: 'policy',
    sourceVersions: { config: 'v1' },
    sourceRootIds: ['root-a', 'root-b'],
  };
  switch (kind) {
    case 'problem':
      return { ...common, kind, patternKey: 'pattern', factRefs: ['fact', 'fact-b'] };
    case 'hypothesis':
      return {
        ...common,
        kind,
        problemId: 'problem',
        expectedSignal: 'fewer failures',
        patternId: 'pattern',
        sourceIds: ['fact', 'fact-b'],
        hypothesis: 'Clarify the review instruction to require verification before approval',
        target: { pipeline: 'build', step: 'review', changeKind: 'additional_prompt' },
        predictedSignal: { code: 'review_return', direction: 'decrease' },
      };
    case 'candidate':
      return {
        ...common,
        kind,
        hypothesisId: 'hypothesis',
        baseDigest: 'base',
        resultDigest: 'result',
        baseSnapshot: 'before',
        resultSnapshot: 'after',
        diff: '-before\n+after',
      };
    case 'experiment':
      return {
        ...common,
        kind,
        candidateId: 'candidate',
        sourceRootId: 'root-a',
        runExperimentId: 'experiment-run',
        admissionId: 'admission',
      };
    case 'proposal':
      return {
        ...common,
        kind,
        experimentId: 'experiment',
        comparisonRef: 'comparison',
        recommendation: 'positive',
      };
    case 'decision':
      return {
        ...common,
        kind,
        proposalId: 'proposal',
        actor: 'operator',
        outcome: 'accepted',
        at: 100,
        shownDigest: 'result',
        shownRevision: rev - 1,
      };
  }
}
export function command(revision: number, event: ImprovementEvent): ImprovementCommand {
  return {
    ...scope,
    id: 'one',
    eventId: `event-${revision}`,
    expectedRevision: revision - 1,
    policyRevision: 'policy',
    event,
  };
}
export function events(): ImprovementEvent[] {
  return [
    {
      type: 'observe',
      entity: entity('problem', 1) as Extract<ImprovementEntity, { kind: 'problem' }>,
    },
    { type: 'analyze' },
    {
      type: 'hypothesize',
      entity: entity('hypothesis', 3) as Extract<ImprovementEntity, { kind: 'hypothesis' }>,
    },
    { type: 'generate' },
    {
      type: 'candidate',
      entity: executableCandidate(),
    },
    {
      type: 'probe',
      entity: entity('experiment', 6) as Extract<ImprovementEntity, { kind: 'experiment' }>,
    },
    { type: 'evaluate', outcome: 'positive', comparisonRef: 'comparison' },
    {
      type: 'propose',
      entity: entity('proposal', 8) as Extract<ImprovementEntity, { kind: 'proposal' }>,
    },
    {
      type: 'decide',
      entity: {
        ...(entity('decision', 9) as Extract<ImprovementEntity, { kind: 'decision' }>),
        shownDigest: executableCandidate().resultDigest,
      },
    },
  ];
}
export function state(): ImprovementState {
  return {
    ...scope,
    id: 'one',
    rev: 1,
    policyRevision: 'policy',
    stage: 'observed',
    entities: [entity('problem', 1)],
    createdAt: 1,
    updatedAt: 1,
  };
}
