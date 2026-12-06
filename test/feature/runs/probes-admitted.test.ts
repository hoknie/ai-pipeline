import { describe, expect, it, vi } from 'vitest';

import { Database } from '../../../src/platform/sqlite/index.ts';
import { RunProbes } from '../../../src/feature/runs/services/index.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { ProbeAdmissionRepository } from '../../../src/feature/runs/repositories/index.ts';
import {
  type ProbeCheck,
  type ProbeExperiment,
  type ProbeLauncher,
  type ProbeQueue,
  type ProbeRunRequest,
  type ProbeStates,
  type ProbeStore,
  type RunCreated,
  type RunState,
} from '../../../src/feature/runs/types/index.ts';
import type { ConfigService } from '../../../src/feature/swarm-config/services/index.ts';
import type { RunStatsPort } from '../../../src/feature/runs/ports/stats/index.ts';

import { CONFIG_TEXT, config as parse, finish, group, run, step } from './helpers.ts';

const VARIANTS_TEXT = `${CONFIG_TEXT}      variants:
        base: { name: Base }
        improved: { name: Improved }
`;

/** A finished probe run in the states: one agent attempt with its usage and a merged group. */
function settled(states: FakeStates, runId: string, tokens = 40): RunState {
  const state = run(1, { id: runId, configText: VARIANTS_TEXT, probeOf: 'source' });
  step(state);
  finish(state, 'done');
  const work = group(state);
  work.status = 'merged';
  work.mergeCommit = 'merge';
  work.attempts[0]!.usage = { inputTokens: tokens, outputTokens: 0 };
  state.run.finishedAt = 1;
  states.states.set(runId, state);
  return state;
}

class MemoryStore implements ProbeStore {
  readonly experiments = new Map<string, ProbeExperiment>();

  save(experiment: ProbeExperiment): void {
    this.experiments.set(experiment.id, experiment);
  }

  load(id: string): ProbeExperiment | null {
    const experiment = this.experiments.get(id);
    return experiment ? structuredClone(experiment) : null;
  }

  list(): ProbeExperiment[] {
    return [...this.experiments.values()];
  }

  writeProposal(id: string): string {
    return `/state/probes/${id}.md`;
  }
}

class FakeStates implements ProbeStates {
  readonly states = new Map<string, RunState>();

  lookup(id: string): RunState | undefined {
    return this.states.get(id);
  }
}

class FakeQueue implements ProbeQueue {
  stopping = false;
  hold: ((repository: string) => string | null) | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work);
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  automaticProbeHold(repository: string): string | null {
    return this.hold?.(repository) ?? null;
  }
}

class FakeLauncher implements ProbeLauncher {
  readonly requests: ProbeRunRequest[] = [];
  readonly created: string[] = [];
  /** The request number that fails, counting from one: a launcher failure is not a crash. */
  failAt: number | null = null;
  private next = 0;

  async createProbe(request: ProbeRunRequest): Promise<RunCreated> {
    this.requests.push(request);
    if (this.failAt !== null && this.requests.length === this.failAt) {
      throw new Error('the git worktree failed');
    }
    this.next += 1;
    const runId = `probe-${request.variant}-${this.next}`;
    this.created.push(runId);
    return {
      runId,
      number: request.number,
      branch: `refs/aip/${runId}/run`,
      groups: [],
      split: true,
      warnings: [],
      harness: 'full',
      probeOf: null,
    };
  }
}

const BASE_CONFIG = parse(VARIANTS_TEXT);
const IMPROVED_CONFIG = structuredClone(BASE_CONFIG);

/** One admitted plan; the automation reserves its places before the start. */
function plan(repetitions = 2) {
  return {
    sourceRun: 'source',
    sourceGroup: 'group-1',
    task: 'task 1',
    baseCommit: 'abc',
    input: {
      groupTitle: 'Group 1',
      split: false,
      provider: null,
      skip: [],
      attachments: [],
      attachmentDigests: {},
      number: 1,
      skills: [],
    },
    repetitions,
    candidates: [
      { variant: 'base', config: BASE_CONFIG },
      { variant: 'improved', config: IMPROVED_CONFIG },
    ],
  };
}

const FINGERPRINT = 'plan-fingerprint';

function setup(hold: ((repository: string) => string | null) | null = null) {
  const store = new MemoryStore();
  const states = new FakeStates();
  const launcher = new FakeLauncher();
  const queue = new FakeQueue();
  queue.hold = hold;
  const source = run(1, { id: 'source', configText: VARIANTS_TEXT });
  states.states.set('source', source);
  const configService = { load: () => parse(VARIANTS_TEXT) } as unknown as ConfigService;
  const probeCheck: ProbeCheck = async () => ({ applied: true, conflicts: [] });
  const database = new Database(':memory:');
  const repository = new ProbeAdmissionRepository(database, {
    taskRunsMax: 12,
    windowRunsMax: 24,
    windowMs: 24 * 60 * 60 * 1000,
  });
  const admissions = { repository, states };
  const stats = { markProbes: vi.fn() } as unknown as RunStatsPort;
  const probeRuns = vi.fn(
    (): { id: string; probeOf: string; createdAt: number; title: string | null }[] => [],
  );
  const build = () =>
    new RunProbes({
      states,
      launcher,
      store,
      config: configService,
      check: probeCheck,
      queue,
      now: () => 1000,
      stats,
      admissions,
      probeRuns,
    });
  /** The reservation the automation paid before the start: the admitted plan of the id. */
  const reserve = (id: string, runs = 4) =>
    repository.reserve({
      id,
      rootRunId: 'source',
      runs,
      now: 900,
      operation: 'automatic',
      fingerprint: FINGERPRINT,
    });
  const admissionRows = () =>
    database
      .prepare('SELECT id, root_run_id AS root, runs, operation FROM probe_admissions')
      .all() as { id: string; root: string; runs: number; operation: string }[];
  const activeOf = (id: string) =>
    (
      database.prepare('SELECT active FROM probe_admissions WHERE id = ?').get(id) as {
        active: number;
      }
    ).active;
  return {
    store,
    states,
    launcher,
    queue,
    repository,
    admissions,
    probeRuns,
    build,
    reserve,
    admissionRows,
    activeOf,
  };
}

describe('the admitted automatic plans of the probes', () => {
  it('recovers the same queued member after scheduling throws and releases its slot without a refund', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    vi.spyOn(f.launcher, 'createProbe').mockImplementation(async (request) => {
      const existing = f.states.lookup(request.runId!);
      if (!existing) {
        f.states.states.set(request.runId!, run(1, { id: request.runId!, probeOf: 'source' }));
        throw new Error('schedule failed after saving the run');
      }
      // The resumed launcher reaches execution under the same id. Its executor exits via the
      // real terminal transition, not a test-side replacement with a settled run.
      transition(existing, { kind: 'cancel', group: null }, 1100);
      return { runId: existing.run.id } as RunCreated;
    });
    const service = f.build();
    await service.startAdmitted({ id: 'pr-admitted', plan: plan(), fingerprint: FINGERPRINT });
    const experiment = f.store.load('pr-admitted')!;
    expect(experiment.stopped).toBeNull();
    expect(experiment.runs).toEqual([]);
    expect(experiment.pendingRuns).toHaveLength(1);
    expect(service.completed()).not.toContain(experiment.id);
    await service.advance();
    expect(f.activeOf(experiment.id)).toBe(1);
    // Bounded recovery passes retry all members, including subsequent pairs.
    for (let pass = 0; pass < 10; pass++) await service.advance();
    expect(f.store.load(experiment.id)?.runs).toHaveLength(4);
    expect(f.states.states.size).toBe(5); // one source, four unique members
    await service.advance();
    expect(f.activeOf(experiment.id)).toBe(0);
    expect(f.admissionRows()[0]?.runs).toBe(4);
  });

  it('retains a live admission when persisting an existing plan fails on retry', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    const service = f.build();
    const request = { id: 'pr-admitted', plan: plan(), fingerprint: FINGERPRINT };
    const first = await service.startAdmitted(request);
    f.states.states.set(first.runIds[0]!.runId, run(1, { id: first.runIds[0]!.runId }));
    vi.spyOn(f.store, 'save').mockImplementationOnce(() => {
      throw new Error('read-only probe directory');
    });
    await expect(service.startAdmitted(request)).rejects.toThrow('read-only');
    expect(f.activeOf(request.id)).toBe(1);
    expect(() =>
      f.repository.reserve({
        id: 'other',
        rootRunId: 'other-source',
        runs: 4,
        now: 1000,
        limits: { globalConcurrency: 1 },
      }),
    ).toThrow();
    expect(f.launcher.created).toHaveLength(2);
  });

  it('holds a probe on a failed wait write instead of throwing before ordinary dispatch', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    const service = f.build();
    const started = await service.startAdmitted({
      id: 'pr-admitted',
      plan: plan(),
      fingerprint: FINGERPRINT,
    });
    f.queue.hold = () => 'paused';
    vi.spyOn(f.store, 'save').mockImplementation(() => {
      throw new Error('EACCES');
    });
    const member = run(1, { id: started.runIds[0]!.runId, probeOf: 'source' });
    expect(service.issuanceHold(member)).toBe('the probe wait cannot be persisted: EACCES');
  });

  it('holds unverified research without throwing when experiment discovery fails', () => {
    const f = setup();
    vi.spyOn(f.store, 'list').mockImplementation(() => {
      throw new Error('unreadable');
    });
    const member = run(1, { id: 'orphan', probeOf: 'source' });
    member.run.origin = 'experiment';
    expect(f.build().issuanceHold(member)).toBe('the probe experiment storage cannot be verified');
  });

  it('shows materialized pending ids and their late token usage without a restart', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    vi.spyOn(f.launcher, 'createProbe').mockImplementation(async (request) => {
      f.states.states.set(request.runId!, run(1, { id: request.runId!, probeOf: 'source' }));
      throw new Error('lost acknowledgement after run creation');
    });
    const probes = f.build();
    await probes.startAdmitted({ id: 'pr-admitted', plan: plan(), fingerprint: FINGERPRINT });
    const id = f.store.load('pr-admitted')!.pendingRuns![0]!.runId;
    await probes.halt('pr-admitted', 'cancelled');
    const before = await probes.show('pr-admitted');
    expect(before.experiment.runs.map((run) => run.runId)).toEqual([id]);
    expect(before.comparison.observations[0]?.finished).toBe(false);
    settled(f.states, id, 73);
    const after = await probes.show('pr-admitted');
    expect(after.experiment.stopped).toBe('cancelled');
    expect(after.comparison.spent.tokens).toBe(73);
    expect(after.comparison.observations[0]?.tokens).toBe(73);
  });

  it('releases admitted-before-file concurrency without refunding the charged plan', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    expect(f.activeOf('pr-admitted')).toBe(1);
    await f.build().releaseUnstarted('pr-admitted');
    expect(f.activeOf('pr-admitted')).toBe(0);
    expect(f.admissionRows()).toEqual([
      { id: 'pr-admitted', root: 'source', runs: 4, operation: 'automatic' },
    ]);
  });

  it('never releases an experiment whose exact member or pending intent has a real run', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    const service = f.build();
    await service.startAdmitted({ id: 'pr-admitted', plan: plan(), fingerprint: FINGERPRINT });
    const stored = f.store.load('pr-admitted')!;
    settled(f.states, stored.runs[0]!.runId);
    await service.releaseUnstarted('pr-admitted');
    expect(f.activeOf('pr-admitted')).toBe(1);
    stored.pendingRuns = [stored.runs[0]!];
    stored.runs = [];
    f.store.save(stored);
    await service.releaseUnstarted('pr-admitted');
    expect(f.activeOf('pr-admitted')).toBe(1);
  });

  it('propagates unreadable experiment storage and keeps the admission active', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    vi.spyOn(f.store, 'load').mockImplementation(() => {
      throw new Error('storage unreadable');
    });
    await expect(f.build().releaseUnstarted('pr-admitted')).rejects.toThrow('storage unreadable');
    expect(f.activeOf('pr-admitted')).toBe(1);
  });

  it('creates the first pair through the internal entry and reserves nothing again', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    const service = f.build();
    const started = await service.startAdmitted({
      id: 'pr-admitted',
      plan: plan(),
      fingerprint: FINGERPRINT,
    });
    expect(started.runIds).toEqual([
      { candidate: 'base', repetition: 1, runId: 'probe-base-1' },
      { candidate: 'improved', repetition: 1, runId: 'probe-improved-2' },
    ]);
    // The pinned configurations and the member titles are the launch input.
    expect(f.launcher.requests.map((request) => [request.variant, request.title])).toEqual([
      ['base', 'probe base 1'],
      ['improved', 'probe improved 1'],
    ]);
    expect(f.launcher.requests.map((request) => JSON.stringify(request.config))).toEqual([
      JSON.stringify(BASE_CONFIG),
      JSON.stringify(IMPROVED_CONFIG),
    ]);
    expect(f.launcher.requests.every((request) => request.probeOf === 'source')).toBe(true);
    expect(f.launcher.requests.every((request) => request.automatic === true)).toBe(true);
    // One reserve, paid before: the internal entry never writes a second admission.
    expect(f.admissionRows()).toEqual([
      { id: 'pr-admitted', root: 'source', runs: 4, operation: 'automatic' },
    ]);
  });

  it('continues an interrupted pair by the member keys with one id per member', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    // A launcher failure is not a crash; the experiment below is repaired to the state a crash
    // leaves: the stored plan has no members yet, the table of runs has the first one.
    f.launcher.failAt = 2;
    await f.build().startAdmitted({ id: 'pr-admitted', plan: plan(), fingerprint: FINGERPRINT });
    const preCrash = f.store.load('pr-admitted')!;
    preCrash.stopped = null;
    preCrash.stopReason = null;
    preCrash.runs = [];
    preCrash.pendingRuns = [
      { candidate: 'base', repetition: 1, runId: 'probe-base-1' },
      ...(preCrash.pendingRuns ?? []),
    ];
    f.store.save(preCrash);
    f.probeRuns.mockReturnValue([
      { id: 'probe-base-1', probeOf: 'source', createdAt: 900, title: 'probe base 1' },
    ]);
    settled(f.states, 'probe-base-1');
    const restarted = f.build();
    const resumed = await restarted.startAdmitted({
      id: 'pr-admitted',
      plan: plan(),
      fingerprint: FINGERPRINT,
    });
    // The kept member is adopted back under its old id; only its missing sibling is created.
    expect(resumed.runIds).toEqual([
      { candidate: 'base', repetition: 1, runId: 'probe-base-1' },
      { candidate: 'improved', repetition: 1, runId: 'probe-improved-2' },
    ]);
    expect(f.launcher.created).toEqual(['probe-base-1', 'probe-improved-2']);
    expect(f.admissionRows()).toHaveLength(1);
    // The experiment goes on: the second repetition starts once the pair has settled.
    for (const runId of f.launcher.created) settled(f.states, runId);
    await restarted.advance();
    expect(f.launcher.created).toHaveLength(4);
  });

  it('refuses another content under one admitted id instead of replacing the plan', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    const service = f.build();
    await service.startAdmitted({ id: 'pr-admitted', plan: plan(), fingerprint: FINGERPRINT });
    const other = plan(6);
    await expect(
      service.startAdmitted({ id: 'pr-admitted', plan: other, fingerprint: 'another-plan' }),
    ).rejects.toMatchObject({ code: 'probe.admission_conflict' });
    expect(f.store.load('pr-admitted')?.repetitions).toBe(2);
    expect(f.launcher.created).toHaveLength(2);
  });

  it('persists the exact member identity before invoking either launch effect', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    const launch = f.launcher.createProbe.bind(f.launcher);
    vi.spyOn(f.launcher, 'createProbe').mockImplementation(async (request) => {
      expect(request.runId).toBeTruthy();
      expect(f.store.load('pr-admitted')?.pendingRuns).toContainEqual({
        candidate: request.variant,
        repetition: 1,
        runId: request.runId,
      });
      return launch(request);
    });
    await f.build().startAdmitted({ id: 'pr-admitted', plan: plan(), fingerprint: FINGERPRINT });
    expect(f.store.load('pr-admitted')?.pendingRuns).toEqual([]);
  });

  it('never adopts another experiment or manual probe by its source and member title', async () => {
    const f = setup(() => 'paused');
    f.reserve('pr-admitted');
    await f.build().startAdmitted({ id: 'pr-admitted', plan: plan(), fingerprint: FINGERPRINT });
    f.probeRuns.mockReturnValue([
      { id: 'manual-base', probeOf: 'source', createdAt: 900, title: 'probe base 1' },
      { id: 'other-base', probeOf: 'source', createdAt: 900, title: 'probe base 1' },
    ]);
    f.queue.hold = null;
    const result = await f
      .build()
      .startAdmitted({ id: 'pr-admitted', plan: plan(), fingerprint: FINGERPRINT });
    expect(result.runIds.map((entry) => entry.runId)).toEqual(['probe-base-1', 'probe-improved-2']);
  });

  it('keeps the finished runs and the paid reserve after a halt, and starts no next batch', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    const service = f.build();
    await service.startAdmitted({ id: 'pr-admitted', plan: plan(), fingerprint: FINGERPRINT });
    for (const runId of f.launcher.created) settled(f.states, runId);
    await service.halt('pr-admitted', 'the improvement was cancelled');
    expect(f.store.load('pr-admitted')).toMatchObject({
      stopped: 'cancelled',
      stopReason: 'the improvement was cancelled',
    });
    await service.advance();
    // The halt ends the plan: the second repetition is never created; the reserve is not refunded.
    expect(f.launcher.created).toHaveLength(2);
    expect(f.admissionRows()[0]).toMatchObject({ runs: 4 });
  });

  it('waits visibly while the queue holds the automatic plan, then starts when it clears', async () => {
    const f = setup(() => 'the task queue is stopped');
    f.reserve('pr-admitted');
    const service = f.build();
    const started = await service.startAdmitted({
      id: 'pr-admitted',
      plan: plan(),
      fingerprint: FINGERPRINT,
    });
    // The hold comes before any effect: no run exists and the wait is visible.
    expect(started.runIds).toEqual([]);
    expect(f.launcher.created).toEqual([]);
    const view = await service.show('pr-admitted');
    expect(view.experiment.waiting).toBe('the task queue is stopped');
    expect(f.store.load('pr-admitted')?.pendingRuns).toEqual([]);
    f.queue.hold = () => null;
    await f.build().advance();
    expect(f.launcher.created).toHaveLength(2);
    expect(f.store.load('pr-admitted')?.waiting).toBeNull();
  });

  it('repeats the pinned configurations between repetitions without rereading the harness', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    const service = f.build();
    await service.startAdmitted({ id: 'pr-admitted', plan: plan(), fingerprint: FINGERPRINT });
    for (const runId of f.launcher.created) settled(f.states, runId);
    // The harness file changed under the experiment: the pinned snapshots still decide.
    f.states.states.get('source')!.run.config = parse(`${CONFIG_TEXT}      variants:
        base: { name: Changed }
        improved: { name: Changed }
`);
    await service.advance();
    expect(f.launcher.created).toHaveLength(4);
    expect(f.launcher.requests.slice(2).map((request) => JSON.stringify(request.config))).toEqual([
      JSON.stringify(BASE_CONFIG),
      JSON.stringify(IMPROVED_CONFIG),
    ]);
  });

  it('uses exact durable membership to recheck a queued automatic member at issuance', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    const probes = f.build();
    const started = await probes.startAdmitted({
      id: 'pr-admitted',
      plan: plan(),
      fingerprint: FINGERPRINT,
    });
    const member = run(1, { id: started.runIds[0]!.runId, probeOf: 'source' });
    const hold = vi.fn(() => 'the improvement is paused');
    f.queue.hold = hold;
    expect(probes.issuanceHold(member)).toBe('the improvement is paused');
    expect(hold).toHaveBeenCalledWith('/repo');
    const manual = run(1, { id: 'manual-same-title', probeOf: 'source' });
    manual.run.title = member.run.title;
    expect(probes.issuanceHold(manual)).toBeNull();
    f.queue.hold = null;
    expect(probes.issuanceHold(member)).toBeNull();
    const orphan = run(1, { id: 'lost-automatic-member', probeOf: 'source' });
    orphan.run.origin = 'experiment';
    expect(probes.issuanceHold(orphan)).toBe('the automatic probe experiment is unavailable');
  });

  it('reproduces the pinned configuration of a member even when its earlier sample is gone', async () => {
    const f = setup();
    f.reserve('pr-wide', 6);
    const service = f.build();
    await service.startAdmitted({
      id: 'pr-wide',
      plan: plan(3),
      fingerprint: FINGERPRINT,
    });
    for (const runId of f.launcher.created) settled(f.states, runId);
    await service.advance();
    for (const runId of f.launcher.created.slice(2)) settled(f.states, runId);
    // The first run of the baseline is gone: the plan does not need it, its pinned snapshot decides.
    f.states.states.delete('probe-base-1');
    await service.advance();
    expect(f.store.load('pr-wide')?.stopped).toBeNull();
    expect(f.launcher.created).toHaveLength(6);
    expect(f.launcher.requests.slice(4).map((request) => JSON.stringify(request.config))).toEqual([
      JSON.stringify(BASE_CONFIG),
      JSON.stringify(IMPROVED_CONFIG),
    ]);
  });

  it('refuses an unknown source run before creating anything', async () => {
    const f = setup();
    f.reserve('pr-admitted');
    const service = f.build();
    await expect(
      service.startAdmitted({
        id: 'pr-admitted',
        plan: { ...plan(), sourceRun: 'missing' },
        fingerprint: FINGERPRINT,
      }),
    ).rejects.toThrow('unknown source run `missing`');
    // The refusal came before any effect: no run and no experiment exist.
    expect(f.launcher.created).toEqual([]);
    expect(f.store.load('pr-admitted')).toBeNull();
  });
});
