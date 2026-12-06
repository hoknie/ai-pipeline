import { expect, it } from 'vitest';
import { researchComparison } from '../../src/app/improvements/research/comparison.ts';
import {
  compareExperiment,
  type ProbeExperiment,
  type ProbeObservation,
} from '../../src/feature/runs/types/index.ts';
import type { RunsServices } from '../../src/feature/runs/services/index.ts';

it('projects the owner comparison and each unknown pair without exposing pinned inputs', async () => {
  const experiment = {
    id: 'e',
    repository: '/repo',
    candidates: ['baseline', 'candidate'],
    repetitions: 4,
    runs: [],
    planned: 8,
    sourceRun: 'root',
    sourceGroup: 'group',
    baseCommit: 'base',
    budget: { maxRuns: 8, maxTokens: null },
    stopped: null,
    configs: { secret: 'PRIVATE_SNAPSHOT' },
  } as unknown as ProbeExperiment;
  const observation = (
    candidate: string,
    repetition: number,
    clean: boolean,
  ): ProbeObservation => ({
    candidate,
    repetition,
    runId: `${candidate}-${repetition}`,
    clean,
    finished: true,
    error: null,
    groups: 1,
    merged: 1,
    conflicts: 0,
    denials: 0,
    outsideChanges: 0,
    verdicts: { done: 1, rejected: 0, needs_human: 0 },
    tokens: 0,
    input: { context: 'same', config: candidate },
  });
  const observations = [
    observation('baseline', 1, false),
    observation('candidate', 1, true),
    observation('baseline', 2, true),
    observation('candidate', 2, false),
    observation('baseline', 3, true),
    observation('candidate', 3, true),
  ];
  const comparison = compareExperiment(experiment, observations);
  const runs = {
    probes: { decisionSnapshot: async () => ({ experiment, comparison }) },
  } as unknown as RunsServices;
  const project = researchComparison(runs);
  const result = await project('e', '/repo');
  expect(result).toMatchObject({
    wins: 1,
    losses: 1,
    ties: 1,
    unknown: 1,
    significant: false,
    minimumPairs: 6,
    significanceLevel: 0.05,
    pairs: [
      { outcome: 'win' },
      { outcome: 'loss' },
      { outcome: 'tie' },
      { outcome: 'unknown', baselineRunId: null, candidateRunId: null },
    ],
  });
  expect(JSON.stringify(result)).not.toContain('PRIVATE_SNAPSHOT');
  expect(await project('e', '/foreign')).toBeNull();
});
