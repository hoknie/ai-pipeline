import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { createImprovementsServices } from '../../../src/feature/improvements/services/create.ts';
import { HypothesisHandoffRepository } from '../../../src/feature/improvements/repositories/handoff.ts';
import type { ImprovementPolicy } from '../../../src/feature/swarm-config/types/index.ts';
import type {
  HypothesisTarget,
  Problem,
} from '../../../src/feature/improvements/types/entities.ts';

it('blocks automatic handoff when rejection precedes recovery of a missing claim result', async () => {
  const database = new Database(':memory:');
  try {
    const services = createImprovementsServices({
      database,
      now: () => 100,
      policy: { resolve: () => ({ mode: 'automatic_probes', revision: 'policy' }) },
    });
    services.detection.recordTerminal({
      stream: 'history',
      watermark: 1,
      facts: ['a', 'b'].map((id) => ({
        id,
        rootId: id,
        repository: '/project',
        pipeline: 'build',
        step: 'review',
        origin: 'ordinary',
        reason: 'review_return',
        at: 99,
        evidenceRef: `event:${id}`,
      })),
    });
    const detection = {
      repository: '/project',
      pipeline: 'build',
      threshold: 2,
      windowMs: 1000,
      cooldownMs: 10,
    };
    const claim = services.detection.claim(
      services.detection.selectPatterns(detection)[0]!.patternKey,
      detection,
    )!;
    services.detection.updateClaim(claim.id, 'claimed', { status: 'sent' });
    const id = `detected:${createHash('sha256').update(claim.id).digest('hex')}`;
    const command = { id, repository: '/project', pipeline: 'build', policyRevision: 'policy' };
    const problem: Problem = {
      ...command,
      improvementId: id,
      id: `${id}:problem`,
      kind: 'problem',
      rev: 1,
      sourceVersions: { normalization: '1' },
      sourceRootIds: ['a', 'b'],
      patternKey: 'pattern',
      factRefs: ['a', 'b'],
    };
    services.state.record({
      ...command,
      expectedRevision: 0,
      eventId: `${id}:1`,
      event: { type: 'observe', entity: problem },
    });
    services.state.record({
      ...command,
      expectedRevision: 1,
      eventId: `${id}:2`,
      event: { type: 'analyze' },
    });
    const target: HypothesisTarget = {
      pipeline: 'build',
      step: 'review',
      changeKind: 'additional_prompt',
    };
    services.state.record({
      ...command,
      expectedRevision: 2,
      eventId: `${id}:3`,
      event: {
        type: 'hypothesize',
        entity: {
          ...problem,
          kind: 'hypothesis',
          id: `${id}:hypothesis`,
          rev: 3,
          problemId: problem.id,
          expectedSignal: 'review_return:decrease',
          patternId: 'pattern',
          sourceIds: ['a', 'b'],
          hypothesis: 'Verify checks',
          target,
          predictedSignal: { code: 'review_return', direction: 'decrease' },
        },
      },
      intent: {
        id: `handoff:${id}:hypothesis`,
        kind: 'generation',
        payload: { hypothesisId: `${id}:hypothesis` },
      },
    });
    const inbox = new HypothesisHandoffRepository(database);
    expect(inbox.pending()).toHaveLength(1);
    // Simulate a crash here: hypothesis and intent exist, but the sent claim has no result.
    services.detection.reject(claim.id, 'operator rejection before recovery');
    expect(services.detection.claims()[0]?.result).toBeUndefined();
    expect(inbox.pending()).toEqual([]);
    expect(services.handoff.dispatch()).toBe(0);
    const budget = {
      cost: 1,
      tokens: 10,
      per_attempt_cost: 1,
      per_attempt_tokens: 10,
      attempts: 1,
      timeout: 1,
      concurrency: 1,
    };
    const policy: ImprovementPolicy = {
      mode: 'automatic_probes',
      scope: { level: 'project', repository: '/project', pipeline: 'build' },
      revision: 'policy',
      history_window: 1,
      min_roots: 2,
      analysis_period: 1,
      cooldown: 1,
      agent: 'claude',
      provider: null,
      model: 'fake',
      projects: ['/project'],
      pipelines: ['build'],
      changes: ['additional_prompt'],
      origins: {},
      unavailableReason: null,
      limits: {
        analysis: budget,
        generation: budget,
        probes: { per_root: 1, per_experiment: 1, per_window: 1, concurrency: 1 },
      },
    };
    await services.hypotheses.scan({
      repository: '/project',
      pipeline: 'build',
      policy,
      targets: [target],
    });
    expect(services.handoff.dispatch()).toBe(0);
    expect(services.state.show({ repository: '/project', id }).state.stage).toBe('hypothesis');
    expect(services.detection.claims()[0]?.status).toBe('rejected');
  } finally {
    database.close();
  }
});
