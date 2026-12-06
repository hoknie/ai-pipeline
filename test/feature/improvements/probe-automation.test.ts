import { describe, expect, it, vi } from 'vitest';

import { Database } from '../../../src/platform/sqlite/index.ts';
import { createImprovementsServices } from '../../../src/feature/improvements/services/create.ts';
import { parseGenerationResponse } from '../../../src/feature/improvements/clients/generation/response.ts';
import type { GeneratorPort } from '../../../src/feature/improvements/ports/generation.ts';
import type { GenerationPreparationPort } from '../../../src/feature/improvements/ports/generation-preparation.ts';
import type {
  ImprovementAdmissionPort,
  ImprovementProbeExperimentsPort,
  ImprovementProbePlanPort,
} from '../../../src/feature/improvements/ports/index.ts';
import type { Hypothesis, Problem } from '../../../src/feature/improvements/types/entities.ts';
import type { ProbeExperimentOutcome } from '../../../src/feature/improvements/ports/probes.ts';
import type {
  ImprovementMode,
  ImprovementReason,
} from '../../../src/feature/improvements/types/state.ts';
import type { ResolvedConfig } from '../../../src/feature/swarm-config/types/index.ts';
import { PROBE_REPETITIONS } from '../../../src/feature/improvements/services/automation/probes.ts';
import { probeExperimentId } from '../../../src/feature/improvements/services/automation/identity.ts';
import { generationMaterialization, generationSnapshot } from './generation-fixture.ts';
import { improvementAdmission } from '../../../src/app/improvements/admission.ts';
import type { ConfigService } from '../../../src/feature/swarm-config/services/index.ts';
import type { RunsServices } from '../../../src/feature/runs/services/index.ts';

/** One fixture with the three automation ports under the test's control. */
function automationFixture() {
  const database = new Database(':memory:');
  let now = 100;
  const policy = {
    revision: 'policy-1',
    mode: 'automatic_probes' as ImprovementMode,
    unavailable: undefined as ImprovementReason | undefined,
    changes: ['additional_prompt', 'skill_reference'] as (
      'additional_prompt' | 'skill_reference'
    )[],
  };
  const generate = vi.fn<GeneratorPort['generate']>(async () => ({
    response: {
      schemaVersion: 1,
      operation: { kind: 'additional_prompt', text: 'Check assertions' },
    },
    cost: 0.1,
    tokens: 10,
  }));
  const preparation: GenerationPreparationPort = {
    baseline: () => ({
      version: 'base-1',
      snapshot: generationSnapshot(),
      context: {
        additionalPrompt: null,
        specialistPrompt: null,
        currentSkills: [],
        availableSkills: [],
      },
    }),
    validate: parseGenerationResponse,
    policy: () => ({
      revision: policy.revision,
      allowed: policy.mode === 'automatic_probes' && !policy.unavailable,
      ...(policy.unavailable ? { reason: policy.unavailable.code } : {}),
      minRoots: 2,
    }),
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
  const plans: ReturnType<typeof Object>[] = [];
  const prepare = vi.fn<ImprovementProbePlanPort['prepare']>(async ({ candidate, repetitions }) => {
    plans.push(candidate);
    return {
      rootRunId: 'run-a',
      sourceGroup: 'group-1',
      task: 'task 1',
      baseCommit: 'abc',
      repetitions,
      baseline: {
        variant: 'default',
        config: candidate.baseSnapshot,
        digest: candidate.baseDigest,
      },
      candidate: {
        variant: 'improved',
        config: candidate.resultSnapshot,
        digest: candidate.resultDigest,
      },
    };
  });
  const planPort: ImprovementProbePlanPort = { prepare };
  const startedExperiments: { id: string; fingerprint: string }[] = [];
  const outcomeQueue: Array<Awaited<ReturnType<ImprovementProbeExperimentsPort['result']>>> = [];
  const experiments: ImprovementProbeExperimentsPort = {
    start: vi.fn(async (plan) => {
      startedExperiments.push({ id: plan.id, fingerprint: plan.fingerprint });
      return { runIds: [] };
    }),
    result: vi.fn(async () => outcomeQueue.shift() ?? null),
    stop: vi.fn(async () => ['run-x']),
  };
  const admissionRefusals: ImprovementReason[] = [];
  const reserves: { operationId: string; runs: number; fingerprint: string }[] = [];
  const admission: ImprovementAdmissionPort = {
    release: vi.fn(async () => undefined),
    reserve: vi.fn<ImprovementAdmissionPort['reserve']>(async (request) => {
      const refusal = admissionRefusals.shift();
      reserves.push({
        operationId: request.operationId,
        runs: request.runs,
        fingerprint: request.planFingerprint,
      });
      if (refusal) return { admitted: false, reason: refusal };
      return { admitted: true, admissionId: request.operationId };
    }),
  };
  const services = createImprovementsServices({
    database,
    now: () => now,
    preparation,
    policy: {
      resolve: () => ({
        mode: policy.mode,
        revision: policy.revision,
        changes: policy.changes,
        ...(policy.unavailable ? { unavailableReason: policy.unavailable } : {}),
      }),
    },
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
    plan: planPort,
    experiments,
    admission,
    reserveAgent: async (request) =>
      services.agentBudget.reserve({
        ...request,
        now: 100,
        timeoutMs: 1000,
        limits: {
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
        },
      }),
  });
  const scope = {
    id: 'one',
    repository: '/project',
    pipeline: 'build',
    policyRevision: policy.revision,
  };
  function seed(id = 'one') {
    const problem: Problem = {
      ...scope,
      kind: 'problem',
      id: `${id}:problem`,
      improvementId: id,
      rev: 1,
      patternKey: 'pattern',
      factRefs: ['event:a', 'event:b'],
      sourceRootIds: ['run-a', 'run-b'],
      sourceVersions: { normalization: '1', harness: 'base-1' },
    };
    const record = (
      expectedRevision: number,
      event: Parameters<typeof services.state.record>[0]['event'],
      intent?: Parameters<typeof services.state.record>[0]['intent'],
    ) =>
      services.state.record({
        ...scope,
        id,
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
      patternId: 'pattern',
      expectedSignal: 'review_return:decrease',
      sourceIds: problem.factRefs,
      evidenceRootIds: ['run-a', 'run-b'],
      hypothesis: 'Check assertions before reporting',
      target: { pipeline: 'build', step: 'review', changeKind: 'additional_prompt' },
      predictedSignal: { code: 'review_return', direction: 'decrease' },
    };
    record(
      2,
      { type: 'hypothesize', entity: hypothesis },
      {
        id: `handoff:${id}:hypothesis`,
        kind: 'generation',
        payload: { hypothesisId: hypothesis.id },
      },
    );
    services.handoff.dispatch();
  }
  const signal = () => new AbortController().signal;
  const intent = () =>
    JSON.parse(
      (
        database.prepare('SELECT record_json FROM improvement_probe_intents LIMIT 1').get() as {
          record_json: string;
        }
      ).record_json,
    ) as {
      id: string;
      status: string;
      reason: string | null;
      experimentId: string;
      updatedAt: number;
      plan: unknown;
    };
  const stage = () => services.state.show(scope).state.stage;
  const dispatchProbes = () => services.probes!.dispatch(signal());
  return {
    database,
    advanceTime: () => (now += 1000),
    services,
    policy,
    generate,
    prepare,
    planPort,
    experiments,
    admission,
    reserves,
    startedExperiments,
    outcomeQueue,
    admissionRefusals,
    seed,
    scope,
    intent,
    stage,
    dispatchProbes,
    dispatchGeneration: () => services.generation.dispatch(signal()),
  };
}

async function published() {
  const f = automationFixture();
  f.seed();
  await f.dispatchGeneration();
  expect(f.intent().status).toBe('planned');
  return f;
}

/** A finished comparison outcome the fake experiments port returns once. */
const outcome = (overrides: Partial<ProbeExperimentOutcome> = {}): ProbeExperimentOutcome => ({
  status: 'ready',
  finished: true,
  comparisonRef: 'probe-comparison:pr-x',
  outcome: 'insufficient',
  reason: null,
  winner: null,
  spent: { runs: 12, tokens: 240, unknownTokens: false },
  ...overrides,
});

describe('the automatic probe dispatcher', () => {
  it('holds an addressed pause across restart while another research proceeds, without refunding cancellation', async () => {
    const f = await published();
    try {
      f.generate.mockResolvedValueOnce({
        response: {
          schemaVersion: 1,
          operation: { kind: 'additional_prompt', text: 'Check second assertions' },
        },
        cost: 0.1,
        tokens: 10,
      });
      f.seed('two');
      await f.dispatchGeneration();
      const original = f.prepare.getMockImplementation()!;
      f.prepare.mockImplementationOnce(async (input) => {
        const plan = await original(input);
        const current = f.services.state.show(f.scope).state;
        f.services.state.pauseCurrent({
          repository: f.scope.repository,
          id: 'one',
          expectedRevision: current.rev,
        });
        return plan;
      });
      await f.dispatchProbes();
      expect(f.stage()).toBe('paused');
      expect(f.reserves).toHaveLength(1);
      expect(f.startedExperiments).toHaveLength(1);
      expect(f.services.state.show({ ...f.scope, id: 'two' }).state.stage).toBe('probing');
      const restarted = createImprovementsServices({
        database: f.database,
        now: () => 200,
        policy: {
          resolve: () => ({
            mode: f.policy.mode,
            revision: f.policy.revision,
            changes: f.policy.changes,
          }),
        },
        plan: f.planPort,
        experiments: f.experiments,
        admission: f.admission,
      });
      await restarted.probes!.dispatch(new AbortController().signal);
      expect(f.reserves).toHaveLength(1);
      expect(f.startedExperiments).toHaveLength(1);
      const before = f.services.agentBudget.reservations(f.scope.repository, 'one');
      await restarted.probes!.cancelCurrent(f.scope, 'cancel-one', {
        code: 'cancelled_by_operator',
      });
      expect(f.services.agentBudget.reservations(f.scope.repository, 'one')).toEqual(before);
      expect(restarted.state.show({ ...f.scope, id: 'two' }).state.stage).toBe('probing');
      expect(f.reserves).toHaveLength(1);
    } finally {
      f.database.close();
    }
  });

  it('rechecks persisted launch dependencies before spending admission budget on a retry', async () => {
    const f = await published();
    f.admissionRefusals.push({ code: 'probe_budget' });
    const verify = vi.fn<NonNullable<ImprovementProbePlanPort['verify']>>(async () => null);
    f.planPort.verify = verify;
    await f.dispatchProbes();
    expect(f.admission.reserve).toHaveBeenCalledTimes(1);
    verify.mockResolvedValue({ reason: 'candidate_probe_input_changed' });
    await f.dispatchProbes();
    expect(verify).toHaveBeenCalledTimes(2);
    expect(f.admission.reserve).toHaveBeenCalledTimes(1);
    expect(f.experiments.start).not.toHaveBeenCalled();
    expect(f.intent().reason).toBe('candidate_probe_input_changed');
    f.database.close();
  });

  it('checks the exact experiment owner and current permission at scheduler issuance', async () => {
    const f = await published();
    expect(f.services.probes!.hold('unknown')).toBe('improvement_owner_missing');
    await f.dispatchProbes();
    const id = f.intent().experimentId;
    expect(f.services.probes!.hold(id)).toBeNull();
    f.policy.changes = ['skill_reference'];
    expect(f.services.probes!.hold(id)).toBe('change_kind_disabled');
    f.policy.changes = ['additional_prompt'];
    f.policy.mode = 'off';
    expect(f.services.probes!.hold(id)).toBe('automatic_probes_disabled');
    f.policy.mode = 'automatic_probes';
    const state = f.services.state.show(f.scope).state;
    f.services.state.record({
      ...f.scope,
      expectedRevision: state.rev,
      eventId: 'pause:issuance',
      event: { type: 'pause', reason: { code: 'operator' } },
    });
    expect(f.services.probes!.hold(id)).toBe('stage:paused');
    await f.services.probes!.cancelCurrent(f.scope, 'cancel:issuance', { code: 'operator' });
    expect(f.services.probes!.hold(id)).toBe('intent:cancelled');
  });
  it('rechecks allowed change kinds live without changing the admission fingerprint', async () => {
    const policy = {
      revision: 'policy-1',
      mode: 'automatic_probes',
      unavailableReason: null,
      changes: ['additional_prompt'],
      limits: { probes: { per_window: 100, per_root: 24, per_experiment: 12, concurrency: 2 } },
    };
    const reserve = vi.fn();
    const admission = improvementAdmission({
      config: {
        resolveImprovementPolicy: () => policy,
        improvementSettings: () => ({ effective: policy }),
      } as unknown as ConfigService,
      runs: {
        states: {
          lookup: () => ({ run: { id: 'run-a', repository: '/project', pipeline: 'build' } }),
        },
      } as unknown as Pick<RunsServices, 'states'>,
      availability: () => () => true,
      now: () => 100,
      reserve,
    });
    const request = {
      improvementId: 'one',
      operationId: 'pr-one',
      repository: '/project',
      pipeline: 'build',
      policyRevision: 'policy-1',
      authorizationRevision: 'policy-1',
      changeKind: 'additional_prompt' as const,
      rootRunId: 'run-a',
      planFingerprint: 'pinned',
      runs: 12,
    };
    expect(await admission.reserve(request)).toMatchObject({ admitted: true });
    policy.revision = 'policy-2';
    expect(
      await admission.reserve({ ...request, authorizationRevision: 'policy-2' }),
    ).toMatchObject({ admitted: true });
    expect(reserve.mock.calls[1]![0].fingerprint).toBe(reserve.mock.calls[0]![0].fingerprint);
    policy.changes = [];
    expect(await admission.reserve({ ...request, authorizationRevision: 'policy-2' })).toEqual({
      admitted: false,
      reason: { code: 'change_kind_disabled' },
    });
    expect(reserve).toHaveBeenCalledTimes(2);
  });
  it('resumes an admitted plan after its probe event committed but start failed', async () => {
    const f = await published();
    vi.mocked(f.experiments.start).mockRejectedValueOnce(new Error('interrupted'));
    await f.dispatchProbes();
    expect(f.stage()).toBe('probing');
    expect(f.intent().status).toBe('admitted');
    f.policy.revision = 'policy-2';
    await f.dispatchProbes();
    expect(f.intent().status).toBe('running');
    expect(f.prepare).toHaveBeenCalledTimes(1);
    expect(f.startedExperiments).toHaveLength(1);
    expect(vi.mocked(f.admission.reserve).mock.calls[1]![0]).toMatchObject({
      policyRevision: 'policy-1',
      authorizationRevision: 'policy-2',
      changeKind: 'additional_prompt',
    });
  });

  it('pins the plan before a reserve with an unknown response and keeps its policy identity', async () => {
    const f = await published();
    vi.mocked(f.admission.reserve).mockImplementationOnce(async () => {
      expect(f.intent().plan).not.toBeNull();
      throw new Error('response lost');
    });
    await f.dispatchProbes();
    const plan = f.intent().plan;
    f.policy.revision = 'policy-2';
    await f.dispatchProbes();
    expect(f.prepare).toHaveBeenCalledTimes(1);
    expect(f.intent().plan).toEqual(plan);
    const requests = vi.mocked(f.admission.reserve).mock.calls.map(([request]) => request);
    expect(requests[1]!.planFingerprint).toBe(requests[0]!.planFingerprint);
    expect(requests[1]!.policyRevision).toBe(requests[0]!.policyRevision);
  });

  it.each(['positive', 'insufficient', 'unsafe'] as const)(
    'continues a durable %s evaluation without executor results or replaying evaluate',
    async (evaluation) => {
      const f = await published();
      await f.dispatchProbes();
      const record = f.services.state.record.bind(f.services.state);
      let interrupted = false;
      vi.spyOn(f.services.state, 'record').mockImplementation((command, effect) => {
        if (
          (command.event.type === 'propose' || command.event.type === 'conclude') &&
          !interrupted
        ) {
          interrupted = true;
          throw new Error('interrupted after evaluation');
        }
        return record(command, effect);
      });
      const result = outcome({ outcome: evaluation, winner: 'improved' });
      f.outcomeQueue.push(result);
      await f.dispatchProbes();
      expect(f.stage()).toBe('evaluated');
      vi.mocked(f.experiments.result).mockRejectedValue(
        new Error('executor unavailable after restart'),
      );
      f.policy.revision = 'policy-2';
      await f.dispatchProbes();
      expect(f.stage()).toBe(evaluation === 'positive' ? 'awaiting_decision' : evaluation);
      expect(f.intent().status).toBe('done');
      expect(f.experiments.result).toHaveBeenCalledTimes(1);
      expect(
        f.services.state.show(f.scope).history.filter((event) => event.event.type === 'evaluate'),
      ).toHaveLength(1);
    },
  );

  it.each(['done', 'cancelled'] as const)(
    'does not recheck unchanged %s history and observes a later telemetry revision once',
    async (status) => {
      const f = await published();
      let revision = 'first';
      f.experiments.observationKey = () => revision;
      await f.dispatchProbes();
      if (status === 'cancelled')
        await f.services.probes!.cancelCurrent(f.scope, 'cancel:revision', { code: 'operator' });
      f.outcomeQueue.push(outcome({ outcome: 'insufficient' }));
      await f.dispatchProbes();
      expect(f.intent().status).toBe(status);
      const count = vi.mocked(f.experiments.result).mock.calls.length;
      await f.dispatchProbes();
      await f.dispatchProbes();
      expect(f.experiments.result).toHaveBeenCalledTimes(count);
      revision = 'late usage';
      f.outcomeQueue.push(outcome({ spent: { runs: 12, tokens: 500, unknownTokens: false } }));
      await f.dispatchProbes();
      expect(f.services.probes!.status('one')[0]?.spent?.tokens).toBe(500);
      expect(f.intent().status).toBe(status);
      await f.dispatchProbes();
      expect(f.experiments.result).toHaveBeenCalledTimes(count + 1);
      expect(f.reserves).toHaveLength(1);
      f.database.close();
    },
  );

  it.each(['pause', 'off', 'cancel'] as const)(
    'refreshes late measurements under %s without advancing or issuing work',
    async (hold) => {
      const f = await published();
      await f.dispatchProbes();
      if (hold === 'off') f.policy.mode = 'off';
      else if (hold === 'cancel') {
        await f.services.probes!.cancelCurrent(f.scope, 'cancel:measurements', {
          code: 'operator',
        });
      } else {
        const state = f.services.state.show(f.scope).state;
        f.services.state.record({
          ...f.scope,
          expectedRevision: state.rev,
          eventId: 'pause:measurements',
          event: { type: 'pause', reason: { code: 'operator' } },
        });
      }
      const before = f.services.state.show(f.scope);
      const status = f.intent().status;
      const runIds = [{ candidate: 'improved', repetition: 5, runId: 'late-run' }];
      f.outcomeQueue.push(outcome({ finished: false, runIds }));
      await f.dispatchProbes();
      expect(f.services.probes!.status('one')[0]).toMatchObject({
        status,
        runIds,
        comparisonRef: 'probe-comparison:pr-x',
        spent: { runs: 12, tokens: 240, unknownTokens: false },
      });
      f.outcomeQueue.push(
        outcome({ runIds, spent: { runs: 12, tokens: 500, unknownTokens: false } }),
      );
      await f.dispatchProbes();
      expect(f.services.probes!.status('one')[0]).toMatchObject({ status, spent: { tokens: 500 } });
      expect(f.services.state.show(f.scope)).toEqual(before);
      expect(f.reserves).toHaveLength(1);
      expect(f.experiments.start).toHaveBeenCalledTimes(1);
      f.database.close();
    },
  );

  it.each(['fail', 'stale'] as const)(
    'stops and releases an admitted plan retired by %s before its experiment is saved',
    async (type) => {
      const f = await published();
      vi.mocked(f.experiments.start).mockRejectedValueOnce(new Error('no experiment saved'));
      await f.dispatchProbes();
      expect(f.intent().status).toBe('admitted');
      const state = f.services.state.show(f.scope).state;
      f.services.state.record({
        ...f.scope,
        expectedRevision: state.rev,
        eventId: `${type}:unstarted`,
        event: { type, reason: { code: 'invalidated' } },
      });
      vi.mocked(f.admission.release!).mockRejectedValueOnce(new Error('release unavailable'));
      await f.dispatchProbes();
      expect(f.intent().status).toBe('admitted');
      await f.dispatchProbes();
      expect(f.intent().status).toBe('cancelled');
      expect(f.experiments.stop).toHaveBeenCalledWith(f.intent().experimentId);
      expect(f.admission.release).toHaveBeenCalledTimes(2);
      expect(f.reserves).toHaveLength(1);
      expect(f.stage()).toBe(type === 'fail' ? 'failed' : 'stale');
      f.database.close();
    },
  );

  it('retries cancellation cleanup without journaling a second cancel event', async () => {
    const f = await published();
    await f.dispatchProbes();
    vi.mocked(f.experiments.result).mockResolvedValue(outcome({ finished: false }));
    vi.mocked(f.experiments.stop).mockRejectedValueOnce(new Error('stop unavailable'));
    await expect(
      f.services.probes!.cancelCurrent(f.scope, 'cancel:one', { code: 'operator' }),
    ).rejects.toThrow('stop unavailable');
    expect(f.stage()).toBe('cancelled');
    f.policy.revision = 'policy-2';
    await f.services.probes!.cancelCurrent(f.scope, 'cancel:one', { code: 'another reason' });
    expect(f.intent().status).toBe('cancelled');
    expect(
      f.services.state.show(f.scope).history.filter((event) => event.event.type === 'cancel'),
    ).toHaveLength(1);
    expect(f.admission.release).not.toHaveBeenCalled();
    const stops = vi.mocked(f.experiments.stop).mock.calls.length;
    await f.services.probes!.cancelCurrent(f.scope, 'cancel:one', { code: 'operator' });
    await f.dispatchProbes();
    expect(f.experiments.stop).toHaveBeenCalledTimes(stops);
    expect(f.admission.release).not.toHaveBeenCalled();
  });

  it.each([
    ['fail', 'running'],
    ['stale', 'running'],
    ['cancel', 'running'],
    ['fail', 'admitted'],
    ['stale', 'admitted'],
    ['cancel', 'admitted'],
  ] as const)(
    'leaves physical-worker release to the executor on %s of an existing %s plan',
    async (type, status) => {
      const f = await published();
      if (status === 'admitted') {
        vi.mocked(f.experiments.start).mockRejectedValueOnce(new Error('start response lost'));
      }
      await f.dispatchProbes();
      expect(f.intent().status).toBe(status);
      vi.mocked(f.experiments.stop).mockResolvedValue([]);
      vi.mocked(f.experiments.result).mockResolvedValue(outcome({ finished: false }));
      if (type === 'cancel') {
        await f.services.probes!.cancelCurrent(f.scope, 'cancel:physical-worker', {
          code: 'operator',
        });
      } else {
        const state = f.services.state.show(f.scope).state;
        f.services.state.record({
          ...f.scope,
          expectedRevision: state.rev,
          eventId: `${type}:physical-worker`,
          event: { type, reason: { code: 'invalidated' } },
        });
        await f.dispatchProbes();
      }
      expect(f.intent().status).toBe('cancelled');
      expect(f.experiments.stop).toHaveBeenCalledWith(f.intent().experimentId);
      expect(f.admission.release).not.toHaveBeenCalled();
      await f.services.probes!.cancel('one');
      expect(f.admission.release).not.toHaveBeenCalled();
      f.database.close();
    },
  );

  it('releases a running intention with no executor experiment during cancellation', async () => {
    const f = await published();
    await f.dispatchProbes();
    vi.mocked(f.experiments.stop).mockResolvedValue([]);
    vi.mocked(f.experiments.result).mockResolvedValue(null);
    await f.services.probes!.cancelCurrent(f.scope, 'cancel:missing-experiment', {
      code: 'operator',
    });
    expect(f.admission.release).toHaveBeenCalledWith(f.intent().experimentId);
    expect(f.intent().status).toBe('cancelled');
    expect(f.reserves).toHaveLength(1);
    f.database.close();
  });

  it('retries a failed release of an unstarted admission even after cancel is durable', async () => {
    const f = await published();
    vi.mocked(f.admission.reserve).mockRejectedValueOnce(new Error('unknown reserve response'));
    await f.dispatchProbes();
    vi.mocked(f.admission.release!).mockRejectedValueOnce(new Error('release unavailable'));
    await expect(
      f.services.probes!.cancelCurrent(f.scope, 'cancel:one', { code: 'operator' }),
    ).rejects.toThrow('release unavailable');
    expect(f.stage()).toBe('cancelled');
    expect(f.intent().status).toBe('planned');
    await f.dispatchProbes();
    expect(f.intent().status).toBe('cancelled');
    expect(f.admission.release).toHaveBeenCalledTimes(2);
    expect(f.experiments.start).not.toHaveBeenCalled();
  });

  it('retires a completed result after the final state event committed but intent write failed', async () => {
    const f = await published();
    await f.dispatchProbes();
    const current = f.services.state.show(f.scope).state;
    const scope = { ...f.scope, policyRevision: f.policy.revision };
    const evaluated = f.services.state.record({
      ...scope,
      expectedRevision: current.rev,
      eventId: `evaluate:${f.intent().experimentId}`,
      event: { type: 'evaluate', outcome: 'insufficient', comparisonRef: 'comparison:durable' },
    });
    f.services.state.record({
      ...scope,
      expectedRevision: evaluated.rev,
      eventId: `conclude:${f.intent().experimentId}`,
      event: { type: 'conclude', outcome: 'insufficient' },
    });
    expect(f.intent().status).toBe('running');
    await f.dispatchProbes();
    expect(f.intent()).toMatchObject({ status: 'done', comparisonRef: 'comparison:durable' });
    expect(f.experiments.result).not.toHaveBeenCalled();
  });

  it('serializes operator cancellation with reserve/start and never revives cancelled work', async () => {
    const f = await published();
    let reserved!: () => void;
    let proceed!: () => void;
    const entered = new Promise<void>((resolve) => {
      reserved = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      proceed = resolve;
    });
    vi.mocked(f.admission.reserve).mockImplementationOnce(async (request) => {
      reserved();
      await pending;
      return { admitted: true, admissionId: request.operationId };
    });
    const dispatch = f.dispatchProbes();
    await entered;
    const cancel = f.services.probes!.cancelCurrent(f.scope, 'cancel:one', { code: 'operator' });
    proceed();
    await Promise.all([dispatch, cancel]);
    expect(f.stage()).toBe('cancelled');
    expect(f.intent().status).toBe('cancelled');
    expect(f.experiments.stop).toHaveBeenCalledTimes(1);
    await f.dispatchProbes();
    expect(f.startedExperiments).toHaveLength(1);
  });

  it('releases an admission whose start never succeeded without refunding the quota', async () => {
    const f = await published();
    vi.mocked(f.experiments.start).mockRejectedValueOnce(new Error('no experiment saved'));
    await f.dispatchProbes();
    await f.services.probes!.cancelCurrent(f.scope, 'cancel:one', { code: 'operator' });
    expect(f.admission.release).toHaveBeenCalledWith(f.intent().experimentId);
    expect(f.reserves).toHaveLength(1);
  });

  it('does not treat unexpected state storage errors as a missing improvement', async () => {
    const f = await published();
    vi.spyOn(f.services.state, 'show').mockImplementationOnce(() => {
      throw new Error('storage unreadable');
    });
    await f.dispatchProbes();
    expect(f.intent().status).toBe('planned');
    expect(f.reserves).toHaveLength(0);
    await f.dispatchProbes();
    expect(f.intent().status).toBe('running');
  });

  it('exposes structured refusal and measured spend without leaking snapshots', async () => {
    const f = await published();
    f.admissionRefusals.push({ code: 'probe_budget', scope: 'global', limit: 12, used: 12 });
    await f.dispatchProbes();
    expect(f.services.probes!.status('one')[0]).toMatchObject({
      admissionReason: { code: 'probe_budget', limit: 12 },
    });
    vi.mocked(f.experiments.start).mockResolvedValueOnce({
      runIds: [{ candidate: 'default', repetition: 0, runId: 'run-first' }],
    });
    await f.dispatchProbes();
    expect(f.services.probes!.status('one')[0]!.runIds).toEqual([
      { candidate: 'default', repetition: 0, runId: 'run-first' },
    ]);
    f.outcomeQueue.push(
      outcome({
        finished: false,
        runIds: [
          { candidate: 'default', repetition: 0, runId: 'run-first' },
          { candidate: 'improved', repetition: 1, runId: 'run-next' },
        ],
      }),
    );
    await f.dispatchProbes();
    expect(f.services.probes!.status('one')[0]).toMatchObject({
      spent: { runs: 12, tokens: 240, unknownTokens: false },
    });
    expect(f.services.probes!.status('one')[0]).not.toHaveProperty('plan');
    expect(f.services.probes!.status('one')[0]!.runIds).toHaveLength(2);
  });
  it('plans, reserves the whole plan once and launches one experiment per candidate', async () => {
    const f = await published();
    await f.dispatchProbes();
    // The admission carried both variants of the whole plan before any effect.
    expect(f.reserves).toHaveLength(1);
    expect(f.reserves[0]).toMatchObject({ runs: PROBE_REPETITIONS * 2 });
    expect(f.intent().experimentId).toBe(probeExperimentId(f.intent().id));
    expect(f.reserves[0]?.operationId).toBe(f.intent().experimentId);
    expect(f.startedExperiments).toHaveLength(1);
    expect(f.startedExperiments[0]?.id).toBe(f.intent().experimentId);
    expect(f.stage()).toBe('probing');
    // A repeated readiness event is the same plan: no second reserve, no second experiment.
    await f.dispatchProbes();
    expect(f.reserves).toHaveLength(1);
    expect(f.startedExperiments).toHaveLength(1);
    // The running plan waits for its comparison; the wait is the visible reason.
    expect(f.intent().status).toBe('running');
    expect(f.intent().reason).toBe('probing');
  });

  it('concludes an insufficient comparison without a proposal and retires the intention', async () => {
    const f = await published();
    f.outcomeQueue.push(outcome({ outcome: 'insufficient' }));
    await f.dispatchProbes();
    await f.dispatchProbes();
    expect(f.stage()).toBe('insufficient');
    expect(f.intent()).toMatchObject({ status: 'done', comparisonRef: 'probe-comparison:pr-x' });
    const state = f.services.state.show(f.scope).state;
    expect(state.entities.some((entity) => entity.kind === 'proposal')).toBe(false);
    expect(state.evaluation).toMatchObject({ outcome: 'insufficient' });
    // A terminal improvement runs no further analysis: the dispatcher has nothing to do.
    await f.dispatchProbes();
    expect(f.startedExperiments).toHaveLength(1);
  });

  it('proposes to a person only after a positive comparison, without applying anything', async () => {
    const f = await published();
    f.outcomeQueue.push(outcome({ outcome: 'positive', winner: 'improved' }));
    await f.dispatchProbes();
    await f.dispatchProbes();
    expect(f.stage()).toBe('awaiting_decision');
    const state = f.services.state.show(f.scope).state;
    const proposal = state.entities.find((entity) => entity.kind === 'proposal') as {
      recommendation: string;
      comparisonRef: string;
    };
    expect(proposal).toMatchObject({
      recommendation: 'positive',
      comparisonRef: 'probe-comparison:pr-x',
    });
    // The proposal of the probes never applies a change: the improvement ends at the decision.
    expect(f.experiments.stop).not.toHaveBeenCalled();
  });

  it('holds a refusal of the shared budget with its reason fields and no effects', async () => {
    const f = await published();
    f.admissionRefusals.push({
      code: 'global_window',
      limit: 24,
      used: 24,
      requested: 12,
    });
    await f.dispatchProbes();
    expect(f.startedExperiments).toEqual([]);
    expect(f.intent()).toMatchObject({
      status: 'planned',
      reason: 'global_window limit 24 used 24 requested 12',
    });
    expect(f.stage()).toBe('candidate');
    // The same refusal is not rewritten; the record keeps its first write.
    const before = f.intent().updatedAt;
    expect(f.advanceTime()).toBeGreaterThan(before);
    f.admissionRefusals.push({ code: 'global_window', limit: 24, used: 24, requested: 12 });
    await f.dispatchProbes();
    expect(f.intent().updatedAt).toBe(before);
    // A genuinely changed refusal must write using the advanced clock.
    f.admissionRefusals.push({ code: 'global_window', limit: 24, used: 23, requested: 12 });
    await f.dispatchProbes();
    expect(f.intent().updatedAt).toBe(before + 1000);
    expect(f.intent().reason).toBe('global_window limit 24 used 23 requested 12');
    // A freed place continues the same intention, still under one experiment id.
    f.outcomeQueue.push(outcome({ outcome: 'insufficient' }));
    await f.dispatchProbes();
    expect(f.startedExperiments).toHaveLength(1);
  });

  it('holds without any spend while the mode is off, a model is unavailable or the plan cannot be pinned', async () => {
    const f = await published();
    f.policy.mode = 'off';
    await f.dispatchProbes();
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.reserves).toEqual([]);
    expect(f.intent().reason).toBe('automatic_probes_disabled');
    f.policy.mode = 'automatic_probes';
    f.policy.unavailable = { code: 'improvements.model_unavailable' };
    await f.dispatchProbes();
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.intent().reason).toBe('improvements.model_unavailable');
    // A pinning refusal holds the plan without a reserve either.
    f.policy.unavailable = undefined;
    f.prepare.mockResolvedValueOnce({ reason: 'candidate_root_gone:run-a' });
    await f.dispatchProbes();
    expect(f.reserves).toEqual([]);
    expect(f.intent().reason).toBe('candidate_root_gone:run-a');
    expect(f.stage()).toBe('candidate');
    // The permission returned: the same intention proceeds under the same experiment id.
    f.outcomeQueue.push(outcome({ outcome: 'insufficient' }));
    await f.dispatchProbes();
    expect(f.startedExperiments).toHaveLength(1);
  });

  it('keeps a paused improvement from new spends and continues it after the resume', async () => {
    const f = await published();
    const state = f.services.state.show(f.scope).state;
    f.services.state.record({
      ...f.scope,
      expectedRevision: state.rev,
      policyRevision: f.policy.revision,
      eventId: 'pause:1',
      event: { type: 'pause', reason: { code: 'operator' } },
    });
    await f.dispatchProbes();
    expect(f.reserves).toEqual([]);
    // The hold shows the operator's own reason: why the plan is not running.
    expect(f.intent().reason).toBe('operator');
    const resumed = f.services.state.show(f.scope).state;
    f.services.state.record({
      ...f.scope,
      expectedRevision: resumed.rev,
      policyRevision: f.policy.revision,
      eventId: 'resume:1',
      event: { type: 'resume' },
    });
    f.outcomeQueue.push(outcome({ outcome: 'insufficient' }));
    await f.dispatchProbes();
    expect(f.startedExperiments).toHaveLength(1);
    expect(f.intent().reason).toBeNull();
  });

  it('makes the operator cancel terminal for this improvement only, keeping history and reserve', async () => {
    const f = await published();
    f.outcomeQueue.push(outcome({ outcome: 'insufficient' }));
    await f.dispatchProbes();
    const cancelled = f.services.state.cancelCurrent(f.scope, 'cancel:1', {
      code: 'operator_cancel',
    });
    expect(cancelled.stage).toBe('cancelled');
    const stopped = await f.services.probes!.cancel('one');
    expect(f.experiments.stop).toHaveBeenCalled();
    expect(stopped).toEqual(['run-x']);
    expect(f.intent()).toMatchObject({ status: 'cancelled', reason: null });
    // The history of the improvement keeps the spent work and the cancel.
    const detail = f.services.state.show(f.scope);
    expect(detail.history.some((event) => event.event.type === 'cancel')).toBe(true);
    expect(detail.history.some((event) => event.event.type === 'probe')).toBe(true);
    // A repeated readiness event does not resume the cancelled plan.
    await f.dispatchProbes();
    expect(f.startedExperiments).toHaveLength(1);
    expect(f.reserves).toHaveLength(1);
    expect(f.stage()).toBe('cancelled');
  });
});
