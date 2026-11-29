import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { createImprovementsServices } from '../../../src/feature/improvements/services/create.ts';
import { PolicyBudgetService } from '../../../src/feature/improvements/services/policy-budget.ts';
import { parseAnalysisResponse } from '../../../src/feature/improvements/clients/analysis/response.ts';
import { detectionPolicy } from '../../../src/feature/improvements/services/hypotheses.ts';
import type { ImprovementPolicy } from '../../../src/feature/swarm-config/types/index.ts';
import type { AnalyzerPort } from '../../../src/feature/improvements/ports/analysis.ts';
import type { HypothesisTarget } from '../../../src/feature/improvements/types/entities.ts';
import type { TerminalFact } from '../../../src/feature/improvements/types/detection.ts';
import { HypothesisHandoffService } from '../../../src/feature/improvements/services/handoff.ts';
import { HypothesisHandoffRepository } from '../../../src/feature/improvements/repositories/handoff.ts';
import { invalid } from '../../../src/platform/errors/index.ts';

const databases: Database[] = [];
const directories: string[] = [];
afterEach(() => {
  databases.splice(0).forEach((db) => db.close());
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});
const limits = {
  cost: 10,
  tokens: 100,
  per_attempt_cost: 2,
  per_attempt_tokens: 20,
  attempts: 1,
  timeout: 1,
  concurrency: 1,
};
const target: HypothesisTarget = {
  pipeline: 'build',
  step: 'review',
  changeKind: 'additional_prompt',
};
function setup(mode: ImprovementPolicy['mode'] = 'proposals') {
  const directory = mkdtempSync(join(tmpdir(), 'aip-hypotheses-'));
  directories.push(directory);
  const file = join(directory, 'state.db');
  const policy: ImprovementPolicy = {
    mode,
    scope: { level: 'project', repository: '/project', pipeline: 'build' },
    revision: 'policy',
    limits: {
      analysis: limits,
      generation: limits,
      probes: { per_root: 1, per_experiment: 1, per_window: 1, concurrency: 1 },
    },
    history_window: 1000,
    min_roots: 2,
    analysis_period: 1,
    cooldown: 10,
    agent: 'claude',
    provider: null,
    model: 'fake',
    projects: ['/project'],
    pipelines: ['build'],
    changes: ['additional_prompt'],
    origins: {},
    unavailableReason: null,
  };
  let now = 1000;
  const analyze = vi.fn<AnalyzerPort['analyze']>(async (request) => ({
    response: {
      patternId: request.patternId,
      sourceIds: (request.facts as { sourceId: string }[]).map((fact) => fact.sourceId),
      hypothesis: 'Add an explicit check-output verification instruction to review',
      target,
      predictedSignal: { code: 'review_return', direction: 'decrease' },
    },
    cost: 1,
    tokens: 7,
  }));
  const reserve = vi.fn();
  let harness = 'original';
  function open(afterReserve?: () => Promise<void>) {
    const database = new Database(file);
    databases.push(database);
    let budget!: PolicyBudgetService;
    const services = createImprovementsServices({
      database,
      now: () => now,
      policy: { resolve: () => ({ mode: policy.mode, revision: policy.revision }) },
      reserveAgent: async (request) => {
        reserve(request);
        const reservation = budget.reserve(request);
        await afterReserve?.();
        return reservation;
      },
      validateResponse: parseAnalysisResponse,
      sourceVersions: () => ({ harness }),
      analyzer: {
        guarantee: () => ({
          model: 'fake',
          upperBound: 2,
          upperBoundTokens: 20,
          timeoutMs: 1000,
          guaranteed: true,
        }),
        analyze,
      },
    });
    budget = new PolicyBudgetService(
      services.agentBudget,
      { resolve: () => ({ policy, global: { analysis: limits, generation: limits } }) },
      () => now,
    );
    return { database, ...services };
  }
  const facts = (roots = ['a', 'b']): TerminalFact[] =>
    roots.map((root) => ({
      id: `fact-${root}`,
      rootId: `root-${root}`,
      repository: '/project',
      pipeline: 'build',
      step: 'review',
      origin: 'ordinary',
      reason: 'review_return',
      at: 999,
      evidenceRef: `event:${root}`,
    }));
  const scan = () => ({ repository: '/project', pipeline: 'build', policy, targets: [target] });
  return {
    open,
    policy,
    analyze,
    reserve,
    scan,
    facts,
    changeSource: () => {
      harness = 'changed';
    },
    advance: () => {
      now += 20_000;
    },
  };
}
function seed(service: ReturnType<ReturnType<typeof setup>['open']>, facts: TerminalFact[]) {
  service.detection.recordTerminal({ stream: 'history', watermark: facts.length, facts });
}

it('reconsiders a refused admission under a new policy without requiring new roots', async () => {
  const fixture = setup();
  fixture.policy.limits.analysis = { ...limits, per_attempt_cost: 1 };
  const service = fixture.open();
  seed(service, fixture.facts());
  await service.hypotheses.scan(fixture.scan());
  await service.hypotheses.scan(fixture.scan());
  expect(fixture.reserve).toHaveBeenCalledTimes(1);
  expect(fixture.analyze).not.toHaveBeenCalled();
  fixture.policy.limits.analysis = { ...limits };
  fixture.policy.revision = 'opened';
  await service.hypotheses.scan(fixture.scan());
  expect(fixture.reserve).toHaveBeenCalledTimes(2);
  expect(fixture.analyze).toHaveBeenCalledTimes(1);
  expect(service.state.list({ repository: '/project' }).items[0]?.stage).toBe('hypothesis');
});

it.each(['paid', 'restart'] as const)(
  'marks %s source drift stale using the saved Problem versions',
  async (boundary) => {
    const fixture = setup('automatic_probes');
    const service = fixture.open();
    seed(service, fixture.facts());
    if (boundary === 'paid') {
      const original = fixture.analyze.getMockImplementation()!;
      fixture.analyze.mockImplementation(async (request, signal) => {
        fixture.changeSource();
        return original(request, signal);
      });
    } else {
      fixture.policy.limits.analysis = { ...limits, per_attempt_cost: 1 };
      await service.hypotheses.scan(fixture.scan());
      expect(fixture.analyze).not.toHaveBeenCalled();
      fixture.changeSource();
      fixture.policy.limits.analysis = { ...limits };
      fixture.policy.revision = 'reopened';
    }
    await fixture.open().hypotheses.scan(fixture.scan());
    const state = service.state.list({ repository: '/project' }).items[0]!;
    expect(state).toMatchObject({
      stage: 'stale',
      reason: { code: 'improvements.analysis_stale' },
    });
    expect(state.entities).toMatchObject([
      { kind: 'problem', sourceVersions: { harness: 'original' } },
    ]);
    expect(fixture.analyze).toHaveBeenCalledTimes(boundary === 'paid' ? 1 : 0);
    expect(service.detection.claims()[0]?.reason).toBe('improvements.analysis_stale');
    expect(service.handoff.dispatch()).toBe(0);
    await fixture.open().hypotheses.scan(fixture.scan());
    expect(fixture.analyze).toHaveBeenCalledTimes(boundary === 'paid' ? 1 : 0);
  },
);

it('does not reserve or send expired evidence when a refused admission condition changes', async () => {
  const fixture = setup();
  fixture.policy.limits.analysis = { ...limits, per_attempt_cost: 1 };
  const service = fixture.open();
  seed(service, fixture.facts());
  await service.hypotheses.scan(fixture.scan());
  expect(service.detection.claims()[0]?.status).toBe('sent');
  fixture.policy.limits.analysis = { ...limits };
  fixture.policy.revision = 'opened';
  fixture.policy.history_window = 1;
  fixture.advance();
  await service.hypotheses.scan(fixture.scan());
  expect(fixture.reserve).toHaveBeenCalledTimes(1);
  expect(fixture.analyze).not.toHaveBeenCalled();
  expect(service.detection.claims()[0]?.reason).toBe('improvements.insufficient_roots');
});

it('checks freshness again after admission and closes an unused reservation with zero usage', async () => {
  const fixture = setup();
  const service = fixture.open();
  seed(service, fixture.facts());
  fixture.reserve.mockImplementation(() => {
    fixture.policy.history_window = 1;
    fixture.advance();
  });
  await service.hypotheses.scan(fixture.scan());
  const saved = service.state.list({ repository: '/project' }).items[0]!;
  expect(fixture.reserve).toHaveBeenCalledTimes(1);
  expect(fixture.analyze).not.toHaveBeenCalled();
  expect(service.analysis.get(saved.id)?.reason?.code).toBe('improvements.analysis_stale');
  expect(service.agentBudget.get(saved.id, 'analysis', 1)).toMatchObject({
    measured: 0,
    measuredTokens: 0,
    finishedAt: 21_000,
  });
  const dispatch = () =>
    service.database
      .prepare('SELECT * FROM improvement_analysis_dispatches WHERE id = ?')
      .get(saved.id);
  const attempt = dispatch();
  await service.hypotheses.scan(fixture.scan());
  await service.hypotheses.scan(fixture.scan());
  expect(dispatch()).toEqual(attempt);
  const restarted = fixture.open();
  await restarted.hypotheses.scan(fixture.scan());
  await restarted.hypotheses.scan(fixture.scan());
  expect(dispatch()).toEqual(attempt);
  expect(fixture.reserve).toHaveBeenCalledTimes(1);
  expect(fixture.analyze).not.toHaveBeenCalled();
  expect(restarted.handoff.dispatch()).toBe(0);
});

it('does not dispatch a snapshot that partially expires while admission is pending', async () => {
  const fixture = setup();
  const service = fixture.open();
  seed(
    service,
    fixture.facts(['a', 'b', 'c']).map((fact, index) => ({
      ...fact,
      at: index === 0 ? 0 : 999,
    })),
  );
  fixture.reserve.mockImplementation(() => {
    fixture.policy.history_window = 1;
  });
  await service.hypotheses.scan(fixture.scan());
  expect(fixture.analyze).not.toHaveBeenCalled();
  expect(service.detection.claims()[0]?.reason).toBe('improvements.analysis_stale');
});

it('re-admits a proven-unsent partial expiry after restart with only the two fresh roots', async () => {
  const fixture = setup();
  fixture.policy.history_window = 21;
  let release!: () => void;
  const service = fixture.open(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  seed(
    service,
    fixture.facts(['a', 'b', 'c', 'd']).map((fact, index) => ({
      ...fact,
      at: index < 2 ? 0 : 999,
    })),
  );
  const pending = service.hypotheses.scan(fixture.scan());
  await vi.waitFor(() => expect(fixture.reserve).toHaveBeenCalledTimes(1));
  fixture.advance();
  release();
  await pending;
  const saved = service.state.list({ repository: '/project' }).items[0]!;
  expect(service.analysis.get(saved.id)).toMatchObject({
    status: 'refused',
    reason: { code: 'improvements.analysis_stale' },
  });
  expect(service.agentBudget.get(saved.id, 'analysis', 1)).toMatchObject({
    measured: 0,
    measuredTokens: 0,
  });
  expect(fixture.analyze).not.toHaveBeenCalled();
  const restarted = fixture.open();
  await restarted.hypotheses.scan(fixture.scan());
  await restarted.hypotheses.scan(fixture.scan());
  await fixture.open().hypotheses.scan(fixture.scan());
  expect(fixture.reserve).toHaveBeenCalledTimes(2);
  expect(fixture.analyze).toHaveBeenCalledTimes(1);
  expect(fixture.analyze.mock.calls[0]![0].facts).toMatchObject([
    { sourceId: 'fact-c', rootId: 'root-c' },
    { sourceId: 'fact-d', rootId: 'root-d' },
  ]);
  expect(restarted.state.show({ repository: '/project', id: saved.id }).state?.stage).toBe(
    'hypothesis',
  );
});

it('does not revive rejected roots when the new re-admission basis expires during model deferral', async () => {
  const fixture = setup('automatic_probes');
  const service = fixture.open();
  seed(service, fixture.facts());
  await service.hypotheses.scan(fixture.scan());
  const rejected = service.detection.claims()[0]!;
  service.detection.reject(rejected.id, 'operator rejection');
  fixture.advance();
  fixture.policy.unavailableReason = { code: 'model_missing' };
  seed(service, [
    ...fixture.facts().map((fact) => ({ ...fact, id: `${fact.id}-recent`, at: 20_999 })),
    ...fixture.facts(['c', 'd']).map((fact) => ({ ...fact, at: 0 })),
  ]);
  await service.hypotheses.scan(fixture.scan());
  expect(service.detection.claims()).toHaveLength(2);
  const deferred = service.detection.claims().find((claim) => claim.id !== rejected.id)!;
  expect(deferred).toMatchObject({
    status: 'claimed',
    rejectionExcludedRoots: ['root-a', 'root-b'],
  });
  fixture.policy.history_window = 1;
  fixture.policy.unavailableReason = null;
  const restarted = fixture.open();
  await restarted.hypotheses.scan(fixture.scan());
  await restarted.hypotheses.scan(fixture.scan());
  expect(fixture.analyze).toHaveBeenCalledTimes(1);
  expect(fixture.reserve).toHaveBeenCalledTimes(1);
  expect(restarted.detection.current(deferred, detectionPolicy(fixture.scan()))).toBe(false);
  expect(restarted.handoff.dispatch()).toBe(0);
  fixture.advance();
  seed(restarted, [
    ...fixture.facts().map((fact) => ({ ...fact, id: `${fact.id}-next`, at: 40_999 })),
    ...fixture.facts(['e']).map((fact) => ({ ...fact, at: 40_999 })),
  ]);
  const next = fixture.open();
  await next.hypotheses.scan(fixture.scan());
  await next.hypotheses.scan(fixture.scan());
  expect(next.detection.selectPatterns(detectionPolicy(fixture.scan()))[0]?.status).toBe(
    'rejected',
  );
  expect(next.detection.claims()).toHaveLength(2);
  expect(fixture.reserve).toHaveBeenCalledTimes(1);
  expect(fixture.analyze).toHaveBeenCalledTimes(1);
  expect(next.handoff.dispatch()).toBe(0);
  seed(
    next,
    fixture.facts(['f']).map((fact) => ({ ...fact, at: 40_999 })),
  );
  await next.hypotheses.scan(fixture.scan());
  await fixture.open().hypotheses.scan(fixture.scan());
  expect(fixture.reserve).toHaveBeenCalledTimes(2);
  expect(fixture.analyze).toHaveBeenCalledTimes(2);
  expect(next.detection.claims()).toHaveLength(3);
  expect(next.detection.claims().find((claim) => claim.status === 'completed')).toMatchObject({
    rejectionExcludedRoots: ['root-a', 'root-b'],
    snapshot: { newRootIds: ['root-e', 'root-f'] },
  });
  expect(next.handoff.dispatch()).toBe(1);
  expect(next.handoff.dispatch()).toBe(0);
});

it.each(['proposals', 'automatic_probes'] as const)(
  'scans actual independent detection claims into a hypothesis in %s, without repeat or restart sends',
  async (mode) => {
    const fixture = setup(mode);
    const service = fixture.open();
    seed(service, fixture.facts(['a']));
    await service.hypotheses.scan(fixture.scan());
    expect(fixture.analyze).not.toHaveBeenCalled();
    seed(service, fixture.facts());
    await service.hypotheses.scan(fixture.scan());
    expect(fixture.reserve).toHaveBeenCalledTimes(1);
    expect(fixture.analyze).toHaveBeenCalledTimes(1);
    const state = service.state.list({ repository: '/project' }).items[0]!;
    expect(state.stage).toBe('hypothesis');
    expect(state.entities[1]).toMatchObject({
      kind: 'hypothesis',
      target,
      sourceIds: ['fact-a', 'fact-b'],
      predictedSignal: { code: 'review_return', direction: 'decrease' },
    });
    expect(service.detection.claims()[0]).toMatchObject({ status: 'completed' });
    expect(service.handoff.dispatch()).toBe(mode === 'automatic_probes' ? 1 : 0);
    expect(service.handoff.dispatch()).toBe(0);
    fixture.advance();
    const restarted = fixture.open();
    await restarted.hypotheses.scan(fixture.scan());
    expect(restarted.handoff.dispatch()).toBe(0);
    expect(fixture.analyze).toHaveBeenCalledTimes(1);
    expect(restarted.state.list({ repository: '/project' }).items[0]?.stage).toBe(
      mode === 'automatic_probes' ? 'generating' : 'hypothesis',
    );
    expect(service.agentBudget.get(state.id, 'analysis', 1)).toMatchObject({
      measured: 1,
      measuredTokens: 7,
    });
  },
);

it('rechecks mode before durable handoff and delivers once after re-enabling', async () => {
  const fixture = setup('automatic_probes');
  const service = fixture.open();
  seed(service, fixture.facts());
  await service.hypotheses.scan(fixture.scan());
  fixture.policy.mode = 'proposals';
  expect(service.handoff.dispatch()).toBe(0);
  fixture.policy.mode = 'off';
  expect(fixture.open().handoff.dispatch()).toBe(0);
  fixture.policy.mode = 'automatic_probes';
  expect(fixture.open().handoff.dispatch()).toBe(1);
  expect(service.handoff.dispatch()).toBe(0);
});

it('invalid output fails durably without a hypothesis, handoff, or second analysis', async () => {
  const fixture = setup('automatic_probes');
  fixture.analyze.mockResolvedValue({
    response: { hypothesis: 'unverifiable' },
    cost: 1,
    tokens: 7,
  });
  const service = fixture.open();
  seed(service, fixture.facts());
  await service.hypotheses.scan(fixture.scan());
  const state = service.state.list({ repository: '/project' }).items[0]!;
  expect(state).toMatchObject({
    stage: 'failed',
    reason: { code: 'improvements.analysis_invalid' },
  });
  expect(state.entities.map((one) => one.kind)).toEqual(['problem']);
  expect(service.detection.claims()[0]?.status).toBe('failed');
  expect(service.handoff.dispatch()).toBe(0);
  fixture.advance();
  const restarted = fixture.open();
  await restarted.hypotheses.scan(fixture.scan());
  expect(fixture.analyze).toHaveBeenCalledTimes(1);
  expect(restarted.handoff.dispatch()).toBe(0);
});

it('does not deliver historical hypotheses lacking full structured validation', async () => {
  const fixture = setup('automatic_probes');
  const service = fixture.open();
  seed(service, fixture.facts());
  await service.hypotheses.scan(fixture.scan());
  const state = service.state.list({ repository: '/project' }).items[0]!;
  const hypothesis = state.entities.find((one) => one.kind === 'hypothesis')!;
  delete hypothesis.predictedSignal;
  service.database
    .prepare('UPDATE improvements SET state_json = ? WHERE id = ?')
    .run(JSON.stringify(state), state.id);
  expect(service.handoff.dispatch()).toBe(0);
});

it('exposes detector rejection suppression when an operator rejects a completed claim', async () => {
  const fixture = setup();
  const service = fixture.open();
  seed(service, fixture.facts());
  await service.hypotheses.scan(fixture.scan());
  service.detection.reject(service.detection.claims()[0]!.id, 'operator rejected hypothesis');
  fixture.advance();
  const restarted = fixture.open();
  seed(restarted, fixture.facts(['a', 'b', 'c']));
  await restarted.hypotheses.scan(fixture.scan());
  expect(restarted.detection.selectPatterns(detectionPolicy(fixture.scan()))[0]?.status).toBe(
    'rejected',
  );
  expect(fixture.analyze).toHaveBeenCalledTimes(1);
});

it('synchronizes rejected downstream state to completed detection claims after restart', async () => {
  const fixture = setup();
  const service = fixture.open();
  seed(service, fixture.facts());
  await service.hypotheses.scan(fixture.scan());
  const state = service.state.list({ repository: '/project' }).items[0]!;
  // Persist the downstream decision projection; this test does not run paid candidate/probe stages.
  state.stage = 'rejected';
  service.database
    .prepare("UPDATE improvements SET stage = 'rejected', state_json = ? WHERE id = ?")
    .run(JSON.stringify(state), state.id);
  fixture.advance();
  const restarted = fixture.open();
  seed(restarted, fixture.facts(['a', 'b', 'c']));
  await restarted.hypotheses.scan(fixture.scan());
  expect(restarted.detection.claims()[0]).toMatchObject({
    status: 'rejected',
    reason: 'improvements.hypothesis_rejected',
  });
  expect(restarted.detection.selectPatterns(detectionPolicy(fixture.scan()))[0]?.status).toBe(
    'rejected',
  );
  expect(fixture.analyze).toHaveBeenCalledTimes(1);
});

it('persists failure under the current revision when policy changes during analysis', async () => {
  const fixture = setup('automatic_probes');
  const original = fixture.analyze.getMockImplementation()!;
  fixture.analyze.mockImplementation(async (request, signal) => {
    fixture.policy.revision = 'changed-during-call';
    fixture.policy.mode = 'off';
    return original(request, signal);
  });
  const service = fixture.open();
  seed(service, fixture.facts());
  await expect(service.hypotheses.scan(fixture.scan())).resolves.toBeUndefined();
  expect(service.state.list({ repository: '/project' }).items[0]).toMatchObject({
    stage: 'failed',
    policyRevision: 'changed-during-call',
    reason: { code: 'improvements.analysis_invalid' },
  });
  expect(service.detection.claims()[0]?.status).toBe('failed');
  expect(service.handoff.dispatch()).toBe(0);
});

it('keeps unavailable claims visible without effects and resumes when capability returns', async () => {
  const fixture = setup();
  fixture.policy.unavailableReason = { code: 'model_missing' };
  const service = fixture.open();
  seed(service, fixture.facts());
  await service.hypotheses.scan(fixture.scan());
  await service.hypotheses.scan(fixture.scan());
  expect(service.detection.claims()[0]).toMatchObject({
    status: 'claimed',
    reason: 'model_missing',
  });
  expect(fixture.reserve).not.toHaveBeenCalled();
  expect(fixture.analyze).not.toHaveBeenCalled();
  fixture.policy.unavailableReason = null;
  await fixture.open().hypotheses.scan(fixture.scan());
  expect(fixture.analyze).toHaveBeenCalledTimes(1);
  expect(service.detection.claims()[0]?.status).toBe('completed');
});

it('recovers an uncertain in-flight send without invoking the analyzer a second time', async () => {
  const fixture = setup('automatic_probes');
  const original = fixture.analyze.getMockImplementation()!;
  let finish!: () => Promise<void>;
  fixture.analyze.mockImplementation(
    (request, signal) =>
      new Promise((resolve) => {
        finish = async () => {
          resolve(await original(request, signal));
        };
      }),
  );
  const service = fixture.open();
  seed(service, fixture.facts());
  const running = service.hypotheses.scan(fixture.scan());
  await vi.waitFor(() => expect(fixture.analyze).toHaveBeenCalledTimes(1));
  const restarted = fixture.open();
  await restarted.hypotheses.scan(fixture.scan());
  expect(restarted.state.list({ repository: '/project' }).items[0]).toMatchObject({
    stage: 'failed',
    reason: { code: 'improvements.analysis_recovery_unknown' },
  });
  expect(restarted.handoff.dispatch()).toBe(0);
  await finish();
  await running;
  expect(fixture.analyze).toHaveBeenCalledTimes(1);
  expect(service.state.list({ repository: '/project' }).items[0]?.stage).toBe('failed');
});

it('does not reserve analysis for a threshold exceeding the structured response bound', async () => {
  const fixture = setup();
  fixture.policy.min_roots = 101;
  const service = fixture.open();
  seed(service, fixture.facts(Array.from({ length: 101 }, (_, i) => String(i))));
  await service.hypotheses.scan(fixture.scan());
  expect(fixture.reserve).not.toHaveBeenCalled();
  expect(fixture.analyze).not.toHaveBeenCalled();
  expect(service.detection.claims()).toEqual([]);
});

it('does not send deferred evidence outside the current window or below a raised threshold', async () => {
  const fixture = setup();
  fixture.policy.unavailableReason = { code: 'model_missing' };
  const service = fixture.open();
  seed(service, fixture.facts());
  await service.hypotheses.scan(fixture.scan());
  fixture.policy.unavailableReason = null;
  fixture.policy.min_roots = 3;
  await service.hypotheses.scan(fixture.scan());
  fixture.policy.min_roots = 2;
  fixture.policy.history_window = 1;
  fixture.advance();
  await service.hypotheses.scan(fixture.scan());
  expect(fixture.reserve).not.toHaveBeenCalled();
});

it('blocks handoff after a detector-only rejection', async () => {
  const fixture = setup('automatic_probes');
  const service = fixture.open();
  seed(service, fixture.facts());
  await service.hypotheses.scan(fixture.scan());
  service.detection.reject(service.detection.claims()[0]!.id, 'operator rejection');
  expect(service.handoff.dispatch()).toBe(0);
});

it.each(['unavailable', 'refused'] as const)(
  'uses only fresh evidence after %s deferral',
  async (deferral) => {
    const fixture = setup();
    if (deferral === 'unavailable') fixture.policy.unavailableReason = { code: 'model_missing' };
    else fixture.policy.limits.analysis = { ...limits, per_attempt_cost: 1 };
    const service = fixture.open();
    seed(
      service,
      fixture.facts(['a', 'b', 'c']).map((fact, index) => ({
        ...fact,
        at: index === 0 ? 0 : 999,
      })),
    );
    await service.hypotheses.scan(fixture.scan());
    fixture.policy.history_window = 1;
    fixture.policy.unavailableReason = null;
    fixture.policy.limits.analysis = { ...limits };
    fixture.policy.revision = 'reopened';
    await fixture.open().hypotheses.scan(fixture.scan());
    expect(fixture.analyze).toHaveBeenCalledTimes(1);
    expect(
      (fixture.analyze.mock.calls[0]![0].facts as { sourceId: string }[]).map(
        (fact) => fact.sourceId,
      ),
    ).toEqual(['fact-b', 'fact-c']);
    expect(service.detection.claims()[0]?.snapshot.sourceRootIds).toEqual(['root-b', 'root-c']);
    expect(service.state.list({ repository: '/project' }).items[0]?.entities[1]).toMatchObject({
      sourceIds: ['fact-b', 'fact-c'],
      evidenceRootIds: ['root-b', 'root-c'],
      sourceRootIds: deferral === 'refused' ? ['root-a', 'root-b', 'root-c'] : ['root-b', 'root-c'],
    });
  },
);

it('restores hypothesis identity after a crash before claim completion and blocks rejected handoff', async () => {
  const fixture = setup('automatic_probes');
  const service = fixture.open();
  seed(service, fixture.facts());
  await service.hypotheses.scan(fixture.scan());
  const claim = service.detection.claims()[0]!;
  const expected = claim.result;
  delete claim.result;
  claim.status = 'sent';
  service.database
    .prepare('UPDATE improvement_detection_claims SET claim_json = ? WHERE id = ?')
    .run(JSON.stringify(claim), claim.id);
  fixture.advance();
  fixture.policy.history_window = 1;
  const restarted = fixture.open();
  await restarted.hypotheses.scan(fixture.scan());
  expect(restarted.detection.claims()[0]).toMatchObject({ status: 'completed', result: expected });
  restarted.detection.reject(claim.id, 'operator rejection after recovery');
  expect(restarted.handoff.dispatch()).toBe(0);
  expect(fixture.analyze).toHaveBeenCalledTimes(1);
});

it.each(['policy', 'target', 'state'] as const)(
  'isolates an expected %s failure to one handoff entry',
  async (boundary) => {
    const fixture = setup('automatic_probes');
    const service = fixture.open();
    seed(service, fixture.facts());
    seed(
      service,
      fixture.facts(['c', 'd']).map((fact) => ({ ...fact, step: 'implement' })),
    );
    await service.hypotheses.scan(fixture.scan());
    const repository = new HypothesisHandoffRepository(service.database);
    const broken = repository.pending()[0]!;
    const record = service.state.record.bind(service.state);
    if (boundary === 'state')
      vi.spyOn(service.state, 'record').mockImplementation((command) => {
        if (command.id === broken.id) throw invalid('config', 'broken project');
        return record(command);
      });
    const handoff = new HypothesisHandoffService({
      repository,
      state: service.state,
      policy: {
        resolve: (scope) => {
          if (boundary === 'policy' && 'id' in scope && scope.id === broken.id)
            throw invalid('config', 'broken project');
          return { mode: 'automatic_probes', revision: fixture.policy.revision };
        },
      },
      targetAvailable: (hypothesis) => {
        if (boundary === 'target' && hypothesis.improvementId === broken.id)
          throw invalid('config', 'broken project');
        return true;
      },
    });
    expect(handoff.dispatch()).toBe(1);
    expect(repository.pending().map((entry) => entry.id)).toEqual([broken.id]);
  },
);

it('keeps transient admission refusal resumable instead of failing the improvement', async () => {
  const fixture = setup();
  const service = fixture.open();
  const run = vi.spyOn(service.analysis, 'run');
  run.mockResolvedValueOnce({
    id: 'refused',
    status: 'refused',
    reason: { code: 'improvements.concurrency' },
  });
  seed(service, fixture.facts());
  await service.hypotheses.scan(fixture.scan());
  expect(service.state.list({ repository: '/project' }).items[0]?.stage).toBe('analyzing');
  expect(service.detection.claims()[0]).toMatchObject({
    status: 'sent',
    reason: 'improvements.concurrency',
  });
  await service.hypotheses.scan(fixture.scan());
  expect(service.detection.claims()[0]).toMatchObject({ status: 'completed' });
  expect(service.detection.claims()[0]?.reason).toBeUndefined();
  expect(fixture.analyze).toHaveBeenCalledTimes(1);
});

it('does not save a hypothesis when rejection arrives during analysis', async () => {
  const fixture = setup('automatic_probes');
  const service = fixture.open();
  const original = fixture.analyze.getMockImplementation()!;
  fixture.analyze.mockImplementation(async (request, signal) => {
    service.detection.reject(service.detection.claims()[0]!.id, 'operator rejection');
    return original(request, signal);
  });
  seed(service, fixture.facts());
  await service.hypotheses.scan(fixture.scan());
  expect(service.state.list({ repository: '/project' }).items[0]?.entities).toHaveLength(1);
  expect(service.handoff.dispatch()).toBe(0);
  expect(service.detection.claims()[0]?.status).toBe('rejected');
});

it('pauses pending admission before send and resumes the same claim exactly once', async () => {
  const fixture = setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const service = fixture.open(() => gate);
  seed(service, fixture.facts());
  const pending = service.hypotheses.scan(fixture.scan());
  await vi.waitFor(() => expect(fixture.reserve).toHaveBeenCalledTimes(1));
  const saved = service.state.list({ repository: '/project' }).items[0]!;
  const claim = service.detection.claims()[0]!;
  expect(service.agentBudget.get(saved.id, 'analysis', 1)).toMatchObject({ finishedAt: null });
  service.state.record({
    ...saved,
    expectedRevision: saved.rev,
    eventId: 'pause-admission',
    event: { type: 'pause', reason: { code: 'operator' } },
  });
  release();
  await pending;
  expect(service.analysis.get(saved.id)).toMatchObject({
    status: 'refused',
    reason: { code: 'improvements.analysis_paused' },
  });
  expect(service.agentBudget.get(saved.id, 'analysis', 1)).toMatchObject({
    finishedAt: 1000,
    measured: 0,
    measuredTokens: 0,
  });
  expect(service.agentBudget.usage('analysis', 1000)).toMatchObject({
    active: 0,
    charged: 0,
    chargedTokens: 0,
    unknown: 0,
    unknownTokens: 0,
  });
  const restarted = fixture.open();
  await restarted.hypotheses.scan(fixture.scan());
  await restarted.hypotheses.scan(fixture.scan());
  expect(fixture.reserve).toHaveBeenCalledTimes(1);
  expect(fixture.analyze).not.toHaveBeenCalled();
  expect(restarted.detection.claims()).toMatchObject([{ id: claim.id, status: 'sent' }]);
  const paused = restarted.state.show({ repository: '/project', id: saved.id }).state!;
  expect(paused.stage).toBe('paused');
  restarted.state.record({
    ...paused,
    expectedRevision: paused.rev,
    eventId: 'resume-admission',
    event: { type: 'resume' },
  });
  await restarted.hypotheses.scan(fixture.scan());
  await restarted.hypotheses.scan(fixture.scan());
  await fixture.open().hypotheses.scan(fixture.scan());
  expect(fixture.reserve).toHaveBeenCalledTimes(2);
  expect(fixture.analyze).toHaveBeenCalledTimes(1);
  expect(restarted.detection.claims()).toMatchObject([{ id: claim.id, status: 'completed' }]);
  expect(restarted.state.show({ repository: '/project', id: saved.id }).state?.stage).toBe(
    'hypothesis',
  );
});

it.each([false, true])(
  'retains a completed response across pause (immediate resume: %s)',
  async (immediate) => {
    const fixture = setup();
    const service = fixture.open();
    const original = fixture.analyze.getMockImplementation()!;
    const control = (type: 'pause' | 'resume') => {
      const current = service.state.list({ repository: '/project' }).items[0]!;
      service.state.record({
        ...current,
        expectedRevision: current.rev,
        eventId: `${type}:${current.rev}`,
        event: type === 'pause' ? { type, reason: { code: 'operator' } } : { type },
      });
    };
    fixture.analyze.mockImplementation(async (request, signal) => {
      control('pause');
      if (immediate) control('resume');
      return original(request, signal);
    });
    seed(service, fixture.facts());
    await service.hypotheses.scan(fixture.scan());
    if (!immediate) {
      expect(service.state.list({ repository: '/project' }).items[0]?.stage).toBe('paused');
      control('resume');
      await fixture.open().hypotheses.scan(fixture.scan());
    }
    expect(service.state.list({ repository: '/project' }).items[0]?.stage).toBe('hypothesis');
    expect(fixture.analyze).toHaveBeenCalledTimes(1);
  },
);
