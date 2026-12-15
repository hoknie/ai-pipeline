import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { AnalyzerPort, GeneratorPort } from '../../src/feature/improvements/ports/index.ts';
import type {
  AnalyzerRequest,
  ImprovementState,
  ProbeIntent,
} from '../../src/feature/improvements/types/index.ts';
import type { ImprovementSettingsView } from '../../src/presentation/ipc/contract/index.ts';
import { terminalFacts } from '../../src/app/improvements/history.ts';
import type { ProbeExperiment } from '../../src/feature/runs/types/index.ts';
import { probeInputKeys } from '../../src/feature/runs/types/index.ts';
import { finish, group, run, step } from '../feature/runs/helpers.ts';
import { git, harness, startRun, until, type Harness } from './harness.ts';

/**
 * The candidate executor requires every specialist of the target pipeline to name a model
 * explicitly; `sonnet` is a built-in alias of the static Claude catalogue.
 */
const PROBE_CONFIG = `swarm:
  max: 3
  specialists:
    coder: { name: Coder, model: sonnet }
    reviewer: { name: Reviewer, permissions: read, model: sonnet }
  pipelines:
    feature:
      steps:
        - { id: code, specialist: coder }
        - { id: review, specialist: reviewer, on_reject: { goto: code, max_rounds: 2 } }
`;

let current: Harness | null = null;
afterEach(async () => {
  await current?.close();
  current = null;
  vi.restoreAllMocks();
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function response(input: AnalyzerRequest) {
  const facts = input.facts as { sourceId: string; rootId: string }[];
  expect(new Set(facts.map((fact) => fact.rootId)).size).toBe(2);
  return {
    response: {
      patternId: input.patternId,
      sourceIds: facts.map((fact) => fact.sourceId),
      hypothesis: 'Require verification evidence in the review instruction before rejecting work',
      target: { pipeline: 'feature', step: 'review', changeKind: 'additional_prompt' },
      predictedSignal: { code: 'review_return', direction: 'decrease' },
    },
    cost: 0.1,
    tokens: 20,
  };
}

function analyzer() {
  return {
    guarantee: vi.fn(() => ({
      model: 'sonnet',
      upperBound: 1,
      upperBoundTokens: 100,
      timeoutMs: 1000,
      guaranteed: true,
    })),
    analyze: vi.fn<AnalyzerPort['analyze']>(async (input) => response(input)),
  };
}

function generator() {
  return {
    guarantee: vi.fn(() => ({
      model: 'sonnet',
      upperBound: 1,
      upperBoundTokens: 100,
      timeoutMs: 1000,
      guaranteed: true,
    })),
    generate: vi.fn<GeneratorPort['generate']>(async () => ({
      response: {
        schemaVersion: 1 as const,
        operation: {
          kind: 'additional_prompt' as const,
          text: 'Require verification evidence before rejecting work',
        },
      },
      cost: 0.1,
      tokens: 20,
    })),
  };
}

async function policy(h: Harness) {
  await h.call('repository_add', { path: h.repo });
  for (const scope of ['global', 'project'] as const) {
    const address = scope === 'global' ? { scope } : { scope, repository: h.repo };
    const before = (await h.call('improvement_settings_get', address)) as ImprovementSettingsView;
    expect(
      await h.call('improvement_settings_set', {
        ...address,
        expectedRevision: before.revision,
        patch: {
          mode: 'automatic_probes',
          projects: [h.repo],
          pipelines: ['feature'],
          changes: ['additional_prompt'],
          agent: 'claude',
          model: 'sonnet',
          min_roots: 2,
          analysis_period: 1,
          analysis: { cost: 10, tokens: 1000, per_attempt_cost: 1, per_attempt_tokens: 100 },
          generation: { cost: 10, tokens: 1000, per_attempt_cost: 1, per_attempt_tokens: 100 },
        },
      }),
    ).toMatchObject({ ok: true });
  }
}

/** Two finished ordinary runs with one rejected review each; probes repeat the first group's task. */
function seed(h: Harness) {
  const baseCommit = git(h.repo, 'rev-parse', 'HEAD');
  const now = Date.now();
  for (const id of ['source-one', 'source-two']) {
    const state = run(1, { id, now: now - 100 });
    state.run.repository = h.repo;
    state.run.origin = 'ordinary';
    state.run.baseCommit = baseCommit;
    state.run.config = h.running.application.services.config.load(h.repo);
    step(state, now - 90);
    finish(state, 'done', { now: now - 80 });
    step(state, now - 70);
    finish(state, 'rejected', { now: now - 60 });
    group(state).status = 'failed';
    state.run.finishedAt = now - 50;
    expect(terminalFacts(state)).toHaveLength(1);
    h.running.application.services.runs.states.add(state);
    h.running.application.services.runs.states.write(state);
  }
}

const states = (h: Harness): ImprovementState[] =>
  h.running.application.services.improvements.state.list({ repository: h.repo }).items;

const rows = (h: Harness, table: string) =>
  h.running.application.database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();

const probeRuns = (h: Harness): { id: string }[] =>
  h.running.application.database
    .prepare('SELECT id FROM runs WHERE probe_of IS NOT NULL ORDER BY id')
    .all() as { id: string }[];

/** Both variants of every probe do the same visible work: the harness comparison itself ties. */
function probeScript(h: Harness) {
  h.script({
    code: [{ write: { 'probe-result.txt': 'probe\n' } }],
    review: [{ verdict: 'done' as const }],
  });
}

const intentsOf = (h: Harness) => rows(h, 'improvement_probe_intents') as { record_json: string }[];

describe('daemon automatic probe improvement', () => {
  it('carries a published candidate through the executor to an insufficient conclusion', async () => {
    const fake = analyzer();
    const gen = generator();
    const h = (current = await harness(
      PROBE_CONFIG,
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
      {
        improvementAnalyzer: fake,
        improvementGenerator: gen,
      },
    ));
    await policy(h);
    // The project improvement policy lives in `aip/settings.yaml` of the working tree: this
    // operator edit is the dirt of the setup, the probes themselves must add nothing.
    const settled = git(h.repo, 'status', '--porcelain');
    const engine = h.running.application.services.runs.engine;
    const schedule = engine.schedule.bind(engine);
    let failedSchedule = false;
    vi.spyOn(engine, 'schedule').mockImplementation(async () => {
      if (!failedSchedule && probeRuns(h).length === 1) {
        failedSchedule = true;
        throw new Error('schedule failed after saving the first queued probe');
      }
      return schedule();
    });
    seed(h);
    const statsParams = { repository: h.repo, since: 1, until: Date.now() + 3_600_000 };
    const ordinaryStats = await h.call('stats_report', statsParams);
    const ordinaryLessons = await h.call('run_lessons', { runId: 'source-one' });
    probeScript(h);
    // Seeds bypass the serial queue, so the project queue is still stopped. The autopilot keeps
    // it running (a running queue without items settles back to stopped), so automatic probes
    // are not held.
    await h.call('queue_settings', { repository: h.repo, autopilot: true });
    await until(
      'the automatic probes to conclude',
      () => states(h)[0]?.stage === 'insufficient',
      60_000,
    );
    const saved = states(h)[0]!;
    expect(failedSchedule).toBe(true);
    expect(rows(h, 'probe_admissions')).toEqual([expect.objectContaining({ active: 0, runs: 12 })]);
    expect(fake.analyze).toHaveBeenCalledTimes(1);
    expect(gen.generate).toHaveBeenCalledTimes(1);
    // One experiment of twelve probe runs; the working tree of the user never sees them.
    expect(probeRuns(h)).toHaveLength(12);
    expect(git(h.repo, 'status', '--porcelain')).toBe(settled);
    expect(intentsOf(h)).toHaveLength(1);
    const intent = JSON.parse(intentsOf(h)[0]!.record_json) as ProbeIntent;
    expect(intent.status).toBe('done');
    expect(intent.comparisonRef).toMatch(/^probe-comparison:/);
    const experiment = h.running.application.services.runs.probes.find(intent.experimentId);
    expect(experiment).toMatchObject({
      automatic: true,
      planned: 12,
      repetitions: 6,
      candidates: ['baseline', 'improved'],
      stopped: null,
      sourceRun: 'source-one',
    });
    expect(intent.plan?.input).toMatchObject({
      groupTitle: 'Group 1',
      split: false,
      provider: null,
      skip: [],
      attachments: [],
      number: 1,
      skills: expect.any(Array),
    });
    for (const skill of intent.plan!.input!.skills)
      expect(skill).toMatchObject({
        path: expect.any(String),
        digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
    expect(experiment?.input).toEqual(intent.plan?.input);
    expect(saved.entities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'experiment', runExperimentId: intent.experimentId }),
      ]),
    );
    expect(saved.entities.some((entity) => entity.kind === 'proposal')).toBe(false);
    expect(saved.evaluation).toEqual({
      outcome: 'insufficient',
      comparisonRef: intent.comparisonRef,
    });
    expect(await h.call('improvement_show', { repository: h.repo, id: saved.id })).toMatchObject({
      resources: {
        probes: [
          expect.objectContaining({
            status: 'done',
            experimentId: intent.experimentId,
            spent: { runs: 12, tokens: expect.any(Number), unknownTokens: false },
            comparisonRef: intent.comparisonRef,
          }),
        ],
      },
    });
    // A probe run keeps its result to itself: no delivery, and it teaches nobody.
    const delivered = await h.status(probeRuns(h)[0]!.id);
    expect(delivered.deliveryStage).toEqual({ status: 'pending' });
    expect(delivered.probeOf).toBe('source-one');
    expect(await h.call('stats_report', statsParams)).toEqual(ordinaryStats);
    expect(await h.call('run_lessons', { runId: 'source-one' })).toEqual(ordinaryLessons);

    // A terminal improvement is durable: a restart and a further discovery pass do nothing.
    await h.restart();
    expect(states(h)).toEqual([saved]);
    expect(probeRuns(h)).toHaveLength(12);
    expect(await h.call('stats_report', statsParams)).toEqual(ordinaryStats);
    expect(await h.call('run_lessons', { runId: 'source-one' })).toEqual(ordinaryLessons);
    expect(fake.analyze).toHaveBeenCalledTimes(1);
    expect(gen.generate).toHaveBeenCalledTimes(1);
    await h.running.application.services.improvements.discovery.tick();
    await pause(300);
    expect(states(h)).toEqual([saved]);
    expect(fake.analyze).toHaveBeenCalledTimes(1);
    expect(probeRuns(h)).toHaveLength(12);
  }, 120_000);

  it('holds the admitted plan while the task queue is stopped and continues only after it runs', async () => {
    const fake = analyzer();
    const gen = generator();
    const h = (current = await harness(
      `${PROBE_CONFIG}      variants:
        base: { steps: { code: { model: sonnet } } }
        strong: { steps: { code: { model: opus } } }
`,
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
      {
        improvementAnalyzer: fake,
        improvementGenerator: gen,
      },
    ));
    await policy(h);
    seed(h);
    probeScript(h);
    await h.call('queue_pause', { repository: h.repo });
    await until(
      'the plan admitted behind the stopped queue',
      () => states(h)[0]?.stage === 'probing',
      30_000,
    );
    const intent = JSON.parse(intentsOf(h)[0]!.record_json) as {
      status: string;
      experimentId: string;
    };
    expect(intent.status).toBe('running');
    const experiment = () => h.running.application.services.runs.probes.find(intent.experimentId)!;
    await until('the visible wait of the plan', () => experiment().waiting !== null, 15_000);
    expect(experiment().waiting).toBe('the task queue of the project is stopped');
    // The whole plan is reserved, but not one probe run exists yet.
    expect(experiment().runs).toEqual([]);
    expect(probeRuns(h)).toEqual([]);
    expect(rows(h, 'probe_admissions')).toEqual([expect.objectContaining({ active: 1, runs: 12 })]);

    // The hold survives a restart; the stopped queue never starts by itself.
    await h.restart();
    expect(experiment().waiting).toBe('the task queue of the project is stopped');
    await pause(1100);
    await h.running.application.services.improvements.discovery.tick();
    expect(probeRuns(h)).toEqual([]);
    expect(
      ((await h.call('queues', {})) as { repository: string; status: string }[]).find(
        (queue) => queue.repository === h.repo,
      ),
    ).toMatchObject({ status: 'stopped' });

    const savedStates = structuredClone(states(h));
    const savedIntents = structuredClone(intentsOf(h));
    const savedReservations = rows(h, 'probe_admissions');
    const configuration = h.running.application.services.config.load(h.repo);
    await h.restart(() => {
      h.environment.EXPERIMENTAL_IMPROVEMENTS = '0';
    });
    await h.running.application.services.improvements.discovery.tick();
    await h.running.application.services.runs.engine.serial(async () => {
      await h.running.application.services.runs.probes.advance();
      await h.running.application.services.runs.engine.schedule();
    });
    await pause(1100);
    expect(probeRuns(h)).toEqual([]);
    expect(states(h)).toEqual(savedStates);
    expect(intentsOf(h)).toEqual(savedIntents);
    expect(rows(h, 'probe_admissions')).toEqual(savedReservations);
    expect(h.running.application.services.config.load(h.repo)).toEqual(configuration);
    expect(fake.analyze).toHaveBeenCalledTimes(1);
    expect(gen.generate).toHaveBeenCalledTimes(1);

    // Manual work has durable manual provenance, so neither its first nor later batch is gated.
    await h.call('queue_settings', { repository: h.repo, autopilot: true });
    const manual = (await h.call('run_contrast', {
      runId: 'source-two',
      candidates: ['base', 'strong'],
      repetitions: 2,
      maxRuns: 4,
    })) as { experiment: { id: string } };
    // Both plans now share the same database: off recovery must resume only the manual one.
    await h.restart();
    await until(
      'manual repetitions finish with the experiment disabled',
      () => {
        const plan = h.running.application.services.runs.probes.find(manual.experiment.id);
        return (
          plan?.runs.length === 4 &&
          plan.runs.every(
            (member) =>
              h.running.application.services.runs.states.get(member.runId).run.finishedAt !== null,
          )
        );
      },
      30_000,
    );
    const ordinary = await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      autoDeliver: false,
      groups: [{ title: 'Ordinary while disabled', task: 'ordinary execution still works' }],
    });
    await h.waitFor(ordinary.runId, (view) => view.finished);
    expect(experiment().runs).toEqual([]);
    expect(intentsOf(h)).toEqual(savedIntents);
    await h.restart(() => {
      h.environment.EXPERIMENTAL_IMPROVEMENTS = '1';
    });

    // The operator turns the autopilot on: the queue runs again and keeps running while idle,
    // and the same plan continues to the same conclusion.
    await h.call('queue_settings', { repository: h.repo, autopilot: true });
    await until('every probe run created', () => experiment().runs.length === 12, 60_000);
    await until('the held plan to conclude', () => states(h)[0]?.stage === 'insufficient', 60_000);
    expect(experiment().waiting ?? null).toBeNull();
    expect(fake.analyze).toHaveBeenCalledTimes(1);
    expect(gen.generate).toHaveBeenCalledTimes(1);
    expect(intentsOf(h)).toHaveLength(1);
    expect(probeRuns(h)).toHaveLength(16);
  }, 180_000);

  it.each(['manual', 'automatic'] as const)(
    'races a real twelve-run candidate plan against manual admission: %s wins',
    async (winner) => {
      const h = (current = await harness(
        PROBE_CONFIG,
        { EXPERIMENTAL_IMPROVEMENTS: '1' },
        {
          improvementAnalyzer: analyzer(),
          improvementGenerator: generator(),
        },
      ));
      await policy(h);
      for (const scope of ['global', 'project'] as const) {
        const address = scope === 'global' ? { scope } : { scope, repository: h.repo };
        const before = (await h.call(
          'improvement_settings_get',
          address,
        )) as ImprovementSettingsView;
        expect(
          await h.call('improvement_settings_set', {
            ...address,
            expectedRevision: before.revision,
            patch: { probes: { per_window: 12, concurrency: 2 } },
          }),
        ).toMatchObject({ ok: true });
      }
      const admission = h.running.application.services.improvements.admission;
      const reserve = admission.reserve.bind(admission);
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      let requested = false;
      let result: Awaited<ReturnType<typeof reserve>> | undefined;
      vi.spyOn(admission, 'reserve').mockImplementation(async (request) => {
        expect(request.runs).toBe(12);
        requested = true;
        await barrier;
        return (result = await reserve(request));
      });
      seed(h);
      h.script({ code: [{ waitFor: h.gate('race'), write: { 'result.txt': 'done\n' } }] });
      await until('automatic executor requests the whole plan', () => requested, 30_000).catch(
        (error) => {
          release();
          throw error;
        },
      );
      // The actual automatic executor is in flight. Put manual work through IPC before
      // releasing that plan's reservation, or let the whole plan reserve first.
      if (winner === 'automatic') {
        release();
        await until('whole automatic plan reserved', () => result !== undefined);
      }
      const manual = await Promise.allSettled([h.call('run_probe', { runId: 'source-one' })]);
      if (winner === 'manual') release();
      await until('automatic admission decided', () => result !== undefined);
      expect(result!.admitted).toBe(winner === 'automatic');
      expect(manual[0]!.status).toBe(winner === 'manual' ? 'fulfilled' : 'rejected');
      if (winner === 'automatic')
        expect(manual[0]).toMatchObject({
          status: 'rejected',
          reason: expect.objectContaining({
            remoteCode: 'probe.budget',
          }),
        });
      else
        expect(result).toEqual({
          admitted: false,
          reason: {
            code: 'probe_budget',
            scope: 'root',
            limit: 12,
            used: 1,
            requested: 12,
          },
        });
      expect(rows(h, 'probe_admissions')).toEqual([
        expect.objectContaining({
          operation: winner,
          runs: winner === 'automatic' ? 12 : 1,
        }),
      ]);
      if (winner === 'manual') {
        await until('public automatic refusal persisted', () =>
          intentsOf(h).some(
            (row) => JSON.parse(row.record_json).admissionReason?.code === 'probe_budget',
          ),
        );
        expect(
          await h.call('improvement_show', { repository: h.repo, id: states(h)[0]!.id }),
        ).toMatchObject({
          resources: {
            probes: [
              expect.objectContaining({
                status: 'planned',
                admissionReason: {
                  code: 'probe_budget',
                  scope: 'root',
                  limit: 12,
                  used: 1,
                  requested: 12,
                },
              }),
            ],
          },
        });
        expect(await h.call('improvement_list', { repository: h.repo })).toMatchObject({
          items: [
            {
              resources: {
                probes: [
                  expect.objectContaining({
                    admissionReason: {
                      code: 'probe_budget',
                      scope: 'root',
                      limit: 12,
                      used: 1,
                      requested: 12,
                    },
                  }),
                ],
              },
            },
          ],
        });
        expect(probeRuns(h)).toHaveLength(1);
      } else {
        expect(probeRuns(h)).toHaveLength(0); // admitted, but task queue is still stopped
      }
      h.open('race');
    },
    60_000,
  );

  it.each(['queue pause', 'improvement pause', 'model unavailable'] as const)(
    'does not launch another pair after %s, and resumes the same paid plan',
    async (hold) => {
      const h = (current = await harness(
        PROBE_CONFIG,
        { EXPERIMENTAL_IMPROVEMENTS: '1' },
        {
          improvementAnalyzer: analyzer(),
          improvementGenerator: generator(),
        },
      ));
      await policy(h);
      seed(h);
      h.script({
        code: [{ write: { 'probe-result.txt': 'probe\n' } }],
        review: [{ waitFor: h.gate('first-pair'), verdict: 'done' }],
      });
      // The pair must own two queue places before its final attempts are held together.
      await h.call('queue_settings', { repository: h.repo, autopilot: true, parallel: 2 });
      await until('first pair created', () => probeRuns(h).length === 2, 30_000);
      await until(
        'both final review attempts actually start',
        () => calls(h).filter((call) => call.step === 'review').length === 2,
        30_000,
      );
      const intent = JSON.parse(intentsOf(h)[0]!.record_json) as { experimentId: string };
      const experiment = () =>
        h.running.application.services.runs.probes.find(intent.experimentId)!;
      const firstIds = probeRuns(h).map(({ id }) => id);
      if (hold === 'queue pause') await h.call('queue_pause', { repository: h.repo });
      else if (hold === 'improvement pause') await improvementControl(h, 'pause');
      else await h.call('queue_pause', { repository: h.repo });
      h.open('first-pair');
      for (const id of firstIds) await h.waitFor(id, (view) => view.finished);
      if (hold === 'model unavailable') {
        // Change project policy only after the in-flight samples settle: an operator edit
        // during an agent attempt would correctly contaminate its outside-change signal.
        await projectPatch(h, { model: 'nonexistent-model-for-probe-test' });
        const settings = (await h.call('improvement_settings_get', {
          scope: 'project',
          repository: h.repo,
        })) as ImprovementSettingsView;
        expect(settings.effective.unavailableReason?.code).toBe('model_unavailable');
        await h.call('queue_start', { repository: h.repo });
      }
      await until(
        'visible hold between pairs',
        () =>
          hold === 'model unavailable'
            ? experiment().waiting != null && !experiment().waiting!.includes('queue')
            : hold === 'improvement pause'
              ? experiment().waiting === 'stage:paused'
              : experiment().waiting === 'the task queue of the project is stopped',
        15_000,
      );
      expect(experiment().waiting).toBe(
        hold === 'model unavailable'
          ? 'model_unavailable'
          : hold === 'improvement pause'
            ? 'stage:paused'
            : 'the task queue of the project is stopped',
      );
      await pause(1100);
      expect(probeRuns(h).map(({ id }) => id)).toEqual(firstIds);
      expect(rows(h, 'probe_admissions')).toEqual([
        expect.objectContaining({ active: 1, runs: 12 }),
      ]);
      const originalKeys = firstIds.map((id) =>
        probeInputKeys(h.running.application.services.runs.states.get(id)),
      );
      const originalConfigs = firstIds.map((id) =>
        structuredClone(h.running.application.services.runs.states.get(id).run.config),
      );
      const originalMembers = structuredClone(experiment().runs);
      const originalInput = structuredClone(experiment().input);
      const originalPinnedConfigs = structuredClone(experiment().configs);
      await h.restart(() => {
        // Crash boundary: the second member exists in runs, but the experiment still has
        // only the first member and its durable pending launch. Recovery must adopt it.
        const path = join(h.state, 'probes', `${intent.experimentId}.json`);
        const partial = JSON.parse(readFileSync(path, 'utf8')) as ProbeExperiment;
        const member = partial.runs.pop()!;
        partial.pendingRuns = [member];
        writeFileSync(path, JSON.stringify(partial));
      });
      await pause(1100);
      expect(probeRuns(h).map(({ id }) => id)).toEqual(firstIds);
      expect(
        firstIds.map((id) => h.running.application.services.runs.states.get(id).run.config),
      ).toEqual(originalConfigs);
      expect(
        firstIds.map((id) => probeInputKeys(h.running.application.services.runs.states.get(id))),
      ).toEqual(originalKeys);
      expect(
        experiment()
          .runs.map(({ runId }) => runId)
          .sort(),
      ).toEqual([...firstIds].sort());
      if (hold === 'queue pause') await h.call('queue_start', { repository: h.repo });
      else if (hold === 'improvement pause') await improvementControl(h, 'resume');
      else {
        await projectPatch(h, { model: 'sonnet' });
        await h.running.application.services.improvements.discovery.tick();
      }
      await until(
        'the next pair actually starts after the live hold clears',
        () => calls(h).filter((call) => call.step === 'code').length > 2,
        30_000,
      );
      await until(
        'same experiment finishes after hold',
        () => ['insufficient', 'unsafe', 'failed'].includes(states(h)[0]?.stage ?? ''),
        60_000,
      ).catch((error) => {
        const state = states(h)[0];
        const saved = experiment();
        throw new Error(
          `${error}\n${JSON.stringify({
            stage: state?.stage,
            reason: state?.reason,
            waiting: saved.waiting,
            stopped: saved.stopped,
            stopReason: saved.stopReason,
            runs: saved.runs,
          })}`,
        );
      });
      const comparison = (
        await h.running.application.services.runs.probes.show(intent.experimentId)
      ).comparison;
      expect(
        states(h)[0]?.stage,
        JSON.stringify({
          reason: comparison.reason,
          status: comparison.status,
          observations: comparison.observations.map(({ runId, error, outsideChanges }) => ({
            runId,
            error,
            outsideChanges,
          })),
          sameInput: comparison.versus.map(({ sameInput }) => sameInput),
        }),
      ).toBe('insufficient');
      expect(experiment().runs).toHaveLength(12);
      expect(experiment().input).toEqual(originalInput);
      expect(experiment().configs).toEqual(originalPinnedConfigs);
      for (const member of experiment().runs) {
        const originalMember = originalMembers.find(
          (original) => original.candidate === member.candidate,
        );
        expect(originalMember).toBeDefined();
        const originalIndex = firstIds.indexOf(originalMember!.runId);
        expect(originalIndex).toBeGreaterThanOrEqual(0);
        const state = h.running.application.services.runs.states.get(member.runId);
        expect(state.run.variant).toBe(member.candidate);
        expect(state.run.config).toEqual(originalConfigs[originalIndex]);
        expect(probeInputKeys(state)).toEqual(originalKeys[originalIndex]);
      }
      expect(
        new Set(experiment().runs.map((run) => `${run.candidate}:${run.repetition}`)).size,
      ).toBe(12);
      expect(rows(h, 'probe_admissions')).toHaveLength(1);
    },
    120_000,
  );

  it('cancels live probes without cancelling ordinary work or refunding the plan', async () => {
    const h = (current = await harness(
      PROBE_CONFIG,
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
      {
        improvementAnalyzer: analyzer(),
        improvementGenerator: generator(),
      },
    ));
    await policy(h);
    seed(h);
    h.script({ code: [{ waitFor: h.gate('cancel'), write: { 'result.txt': 'done\n' } }] });
    await h.call('queue_settings', { repository: h.repo, autopilot: true, parallel: 3 });
    await until('first pair starts', () => probeRuns(h).length === 2, 30_000);
    const activeProbes = probeRuns(h);
    await until(
      'both probe workers actually start behind the closed gate',
      () => activeProbes.every(({ id }) => calls(h).some((call) => call.cwd.includes(id))),
      30_000,
    );
    const ordinary = await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      autoDeliver: false,
      groups: [{ title: 'Ordinary', task: 'must survive cancellation' }],
    });
    const id = states(h)[0]!.id;
    await until(
      'ordinary worker also waits behind the closed gate',
      () => calls(h).some((call) => call.cwd.includes(ordinary.runId)),
      30_000,
    );
    expect(await h.call('improvement_cancel', { repository: h.repo, id })).toMatchObject({
      cancelled: true,
    });
    // Cancellation must stop running workers, not let them finish after opening their gate.
    for (const probe of activeProbes) {
      const cancelled = await h.waitFor(probe.id, (view) => view.finished);
      expect(cancelled.state).toBe('cancelled');
      expect(cancelled.groups.map((group) => group.status)).toEqual(['cancelled']);
      expect((await h.group(probe.id, cancelled.groups[0]!.slug)).attempts).toEqual([
        expect.objectContaining({ stepId: 'code', status: 'cancelled' }),
      ]);
    }
    expect((await h.status(ordinary.runId)).finished).toBe(false);
    await until('cancelled probes release concurrency, not spend', () =>
      (rows(h, 'probe_admissions') as { active: number }[]).every((row) => row.active === 0),
    );
    h.open('cancel');
    await h.waitFor(ordinary.runId, (view) => view.finished);
    expect((await h.status(ordinary.runId)).groups[0]?.status).toBe('merged');
    expect(states(h)[0]?.stage).toBe('cancelled');
    expect(probeRuns(h)).toHaveLength(2);
    expect(rows(h, 'probe_admissions')).toEqual([expect.objectContaining({ runs: 12 })]);
    await h.restart();
    await h.running.application.services.improvements.discovery.tick();
    await pause(1100);
    expect(states(h)[0]?.stage).toBe('cancelled');
    expect(probeRuns(h)).toHaveLength(2);
  }, 90_000);

  it('starts ordinary work before waiting automatic probe attempts when a slot is released', async () => {
    const h = (current = await harness(
      PROBE_CONFIG.replace('max: 3', 'max: 1'),
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
      {
        improvementAnalyzer: analyzer(),
        improvementGenerator: generator(),
      },
    ));
    await policy(h);
    seed(h);
    h.script({ code: [{ waitFor: h.gate('priority'), write: { 'result.txt': 'done\n' } }] });
    // Admit all three runs; swarm.max=1, not queue admission, chooses the next actual worker.
    await h.call('queue_settings', { repository: h.repo, autopilot: true, parallel: 3 });
    await until(
      'one probe actually starts',
      () => calls(h).some((call) => call.step === 'code'),
      30_000,
    );
    const ordinary = await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      autoDeliver: false,
      groups: [{ title: 'Urgent', task: 'ordinary work takes priority' }],
    });
    const beforeRelease = calls(h);
    expect(beforeRelease).toHaveLength(1);
    h.open('priority');
    await until('the next worker of any specialization starts', () => calls(h).length > 1);
    expect(calls(h)[1]!.cwd).toContain(ordinary.runId);
    await h.waitFor(ordinary.runId, (view) => view.finished);
    await until(
      'a waiting probe actually starts',
      () => calls(h).filter((call) => call.step === 'code').length >= 3,
      30_000,
    );
    const starts = calls(h).filter((call) => call.step === 'code');
    expect(starts[1]!.cwd).toContain(ordinary.runId);
    expect(starts[2]!.cwd).not.toContain(ordinary.runId);
  }, 90_000);
});

async function projectPatch(h: Harness, patch: { model: string }) {
  const address = { scope: 'project' as const, repository: h.repo };
  const before = (await h.call('improvement_settings_get', address)) as ImprovementSettingsView;
  expect(
    await h.call('improvement_settings_set', {
      ...address,
      expectedRevision: before.revision,
      patch,
    }),
  ).toMatchObject({ ok: true });
}

async function improvementControl(h: Harness, type: 'pause' | 'resume') {
  const state = states(h)[0]!;
  await h.running.application.services.improvements.state.record({
    id: state.id,
    repository: h.repo,
    pipeline: state.pipeline,
    expectedRevision: state.rev,
    policyRevision: state.policyRevision,
    eventId: `test:${type}`,
    event: type === 'pause' ? { type, reason: { code: 'operator_pause' } } : { type },
  });
}

function calls(h: Harness): { step: string; cwd: string }[] {
  try {
    return readFileSync(join(h.fakeState, 'calls.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
