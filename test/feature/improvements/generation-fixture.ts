import { vi } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { createImprovementsServices } from '../../../src/feature/improvements/services/create.ts';
import { parseGenerationResponse } from '../../../src/feature/improvements/clients/generation/response.ts';
import type { GeneratorPort } from '../../../src/feature/improvements/ports/generation.ts';
import type { GenerationPreparationPort } from '../../../src/feature/improvements/ports/generation-preparation.ts';
import type { Hypothesis, Problem } from '../../../src/feature/improvements/types/entities.ts';
import type { ImprovementMode } from '../../../src/feature/improvements/types/state.ts';
import {
  materializeImprovementCandidate,
  parseYaml,
} from '../../../src/feature/swarm-config/services/index.ts';
import type {
  ImprovementCandidateOperation,
  ResolvedConfig,
} from '../../../src/feature/swarm-config/types/index.ts';

export function generationMaterialization(
  prompt: string,
  operation: ImprovementCandidateOperation,
) {
  const tree = parseYaml(
    `swarm:
  specialists:
    reviewer: { name: Reviewer, model: sonnet, permissions: read }
  pipelines:
    build:
      steps: [{ id: review, specialist: reviewer, human_review: true }]
`,
    'test',
  ) as any;
  tree.swarm.pipelines.build.steps[0].additional_prompt = prompt;
  return materializeImprovementCandidate({
    tree,
    pipeline: 'build',
    step: 'review',
    operation,
    skills: [],
    modelAvailable: () => true,
  });
}

export function generationSnapshot(prompt = 'old'): string {
  return generationMaterialization(prompt, { kind: 'additional_prompt', text: 'fixture addition' })
    .baseSnapshot;
}

export function generationFixture(database = new Database(':memory:')) {
  let mode: ImprovementMode = 'automatic_probes';
  let revision = 'policy';
  let base = { version: 'base-1', snapshot: generationSnapshot() };
  const generate = vi.fn<GeneratorPort['generate']>(async () => ({
    response: {
      schemaVersion: 1,
      operation: { kind: 'additional_prompt', text: 'Check assertions' },
    },
    cost: 0.1,
    tokens: 10,
  }));
  const preparation: GenerationPreparationPort = {
    baseline: () => base,
    validate: parseGenerationResponse,
    policy: () => ({ revision, allowed: mode === 'automatic_probes', minRoots: 2 }),
    materialize: (_hypothesis, frozen, operation) => {
      const config = JSON.parse(frozen.snapshot) as ResolvedConfig;
      const step = config.pipelines
        .find((p) => p.id === 'build')!
        .steps.find((s) => s.id === 'review')!;
      const candidate = generationMaterialization(step.additionalPrompt ?? '', operation);
      if (candidate.baseSnapshot !== frozen.snapshot) throw new Error('Fixture baseline mismatch');
      return candidate.resultSnapshot;
    },
  };
  const limits = {
    global24h: 10,
    global24hTokens: 1000,
    project24h: 10,
    project24hTokens: 1000,
    globalSlots: 2,
    projectSlots: 2,
    maxAttempts: 1,
    maxTimeoutMs: 1000,
    perAttempt: 1,
    perAttemptTokens: 100,
  };
  const services = createImprovementsServices({
    database,
    now: () => 100,
    preparation,
    policy: { resolve: () => ({ mode, revision }) },
    generator: {
      guarantee: () => ({
        model: 'fake',
        guaranteed: true,
        timeoutMs: 1000,
        upperBound: 1,
        upperBoundTokens: 100,
      }),
      generate,
    },
    reserveAgent: async (request) =>
      services.agentBudget.reserve({ ...request, now: 100, timeoutMs: 1000, limits }),
  });
  function seed(id = 'one', roots = ['a', 'b'], pattern = 'pattern') {
    const scope = { id, repository: '/project', pipeline: 'build', policyRevision: revision };
    const problem: Problem = {
      ...scope,
      kind: 'problem',
      id: `${id}:problem`,
      improvementId: id,
      rev: 1,
      patternKey: pattern,
      factRefs: roots.map((root) => `event:${root}`),
      sourceRootIds: roots,
      sourceVersions: { normalization: '1', harness: base.version },
    };
    const record = (
      expectedRevision: number,
      event: Parameters<typeof services.state.record>[0]['event'],
      intent?: Parameters<typeof services.state.record>[0]['intent'],
    ) =>
      services.state.record({
        ...scope,
        expectedRevision,
        eventId: `${id}:${expectedRevision + 1}`,
        event,
        intent,
      });
    record(0, { type: 'observe', entity: problem });
    record(1, { type: 'analyze' });
    const hypothesis: Hypothesis = {
      ...problem,
      id: `${id}:hypothesis`,
      kind: 'hypothesis',
      rev: 3,
      problemId: problem.id,
      patternId: pattern,
      expectedSignal: 'review_return:decrease',
      sourceIds: problem.factRefs,
      evidenceRootIds: roots,
      hypothesis: 'Check assertions before reporting',
      target: { pipeline: 'build', step: 'review', changeKind: 'additional_prompt' },
      predictedSignal: { code: 'review_return', direction: 'decrease' },
    };
    record(
      2,
      { type: 'hypothesize', entity: hypothesis },
      {
        id: `handoff:${hypothesis.id}`,
        kind: 'generation',
        payload: { hypothesisId: hypothesis.id },
      },
    );
    services.handoff.dispatch();
    return { hypothesis, scope, record, current: () => services.state.show(scope).state };
  }
  return {
    database,
    services,
    preparation,
    generate,
    seed,
    setMode: (value: ImprovementMode) => {
      mode = value;
    },
    setRevision: (value: string) => {
      revision = value;
    },
    setBase: (value: typeof base) => {
      base = value;
    },
  };
}
