import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttemptStarter } from '../../../src/feature/runs/services/effects/attempts.ts';
import type { AttemptParts } from '../../../src/feature/runs/services/effects/attempts.ts';
import type { EffectDependencies } from '../../../src/feature/runs/services/effects/context.ts';
import { launchProcess } from '../../../src/feature/agents/services/index.ts';
import type { Runtime } from '../../../src/feature/agents/types/index.ts';
import type { RuntimeSettings } from '../../../src/feature/swarm-config/types/index.ts';
import { readyWorkspace } from '../../../src/feature/runs/services/effects/prepare/workspace.ts';
import {
  ensureConversation,
  startWithRegistryProject,
} from '../../../src/feature/runs/services/effects/conversations.ts';
import {
  guardProbeInput,
  readyToLaunch,
} from '../../../src/feature/runs/services/effects/prepare/probe-input.ts';
import { claimWriter } from '../../../src/feature/runs/services/effects/unit/runtime.ts';
import { run, step, runningAttempt } from './helpers.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';

vi.mock('../../../src/feature/agents/services/index.ts', async (original) => ({
  ...(await original<object>()),
  launchProcess: vi.fn(() => ({})),
}));
vi.mock('../../../src/feature/runs/services/effects/conversations.ts', async (original) => ({
  ...(await original<object>()),
  ensureConversation: vi.fn(),
  startWithRegistryProject: vi.fn(
    (_deps: unknown, _state: unknown, _slug: string, _seq: number, begin: () => Promise<void>) =>
      begin(),
  ),
}));
vi.mock('../../../src/feature/runs/services/effects/prepare/workspace.ts', () => ({
  readyWorkspace: vi.fn(async () => '/workspace'),
}));
vi.mock('../../../src/feature/runs/services/effects/prepare/index.ts', () => ({
  withServers: async (
    _deps: unknown,
    _state: unknown,
    _key: unknown,
    _runtime: unknown,
    specialist: unknown,
  ) => specialist,
  loadCheckpoint: vi.fn(),
  saveSession: vi.fn(),
}));
vi.mock('../../../src/feature/runs/services/effects/skills/index.ts', () => ({
  logSkillWarnings: vi.fn(),
  startWithSkills: async (
    _deps: unknown,
    _state: unknown,
    _key: unknown,
    _specialist: unknown,
    _runtime: unknown,
    _lessons: unknown,
    _directory: unknown,
    begin: (skills: unknown) => Promise<void>,
    _fail: unknown,
    settled: () => void,
  ) => {
    try {
      await begin({ directory: null, warnings: [] });
    } finally {
      settled();
    }
  },
}));
vi.mock('../../../src/feature/runs/services/effects/conversations/observe.ts', () => ({
  observeAttempt: vi.fn(),
}));
vi.mock('../../../src/feature/runs/services/effects/prepare/probe-input.ts', () => ({
  guardProbeInput: vi.fn(async () => true),
  readyToLaunch: vi.fn(async () => true),
}));
vi.mock('../../../src/feature/runs/services/effects/unit/runtime.ts', () => ({
  claimWriter: vi.fn(async () => true),
  watchWriter: vi.fn(),
  writerTimeout: () => 10000,
}));

const directories: string[] = [];
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.clearAllMocks();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  vi.useFakeTimers();
  const directory = mkdtempSync(join(tmpdir(), 'aip-launch-snapshot-'));
  directories.push(directory);
  const state = run(1);
  state.run.repository = directory;
  step(state);
  const attempt = runningAttempt(state);
  // The proxy snapshot, rather than conversation filesystem IO, is under test here.
  attempt.generation = null;
  const settings = structuredClone(state.run.config.runtimes);
  const runtimeSettings = vi.fn().mockReturnValue(settings);
  const buildLaunch = vi.fn((_input: Parameters<Runtime['buildLaunch']>[0]) => ({
    command: '/bin/sh',
    args: [],
  }));
  const runtime = {
    name: attempt.runtime,
    executable: '/bin/sh',
    buildLaunch,
    createParser: vi.fn(() => ({})),
  };
  const runtimeFor = vi.fn((_name: string, _settings: RuntimeSettings) => runtime);
  const isEnabled = vi.fn(() => true);
  const apply = vi.fn().mockResolvedValue(undefined);
  const environment = { PATH: '/bin', BASE: 'before' };
  const proxy = vi.fn(() => 'http://before');
  const context = {
    apply,
    save: vi.fn(),
    stopping: false,
    serial: async (job: () => unknown) => job(),
  };
  const deps = {
    config: { runtimeSettings },
    agents: { runtimeFor, isEnabled },
    environment,
    network: { proxy },
    context,
    remoteMcp: { attemptEnded: vi.fn() },
    lessons: { blockFor: () => null },
    now: () => 1000,
    entry: ['aip'],
    socket: '/socket',
    timings: { drainMs: 10 },
    publish: { logGrew: vi.fn() },
  } as unknown as EffectDependencies;
  const parts = {
    actions: { discardChanges: vi.fn() },
    outside: { begin: vi.fn(), forget: vi.fn() },
    running: { issueToken: () => 'token', add: vi.fn(), dropToken: vi.fn() },
    usage: { report: vi.fn() },
  } as unknown as AttemptParts;
  const starter = new AttemptStarter(deps, parts);
  return {
    state,
    attempt,
    settings,
    runtimeSettings,
    runtimeFor,
    isEnabled,
    apply,
    stamps: () =>
      apply.mock.calls.flatMap((call) =>
        call[1].kind === 'attempt_observation' ? [call[1].stamp, ...(call[1].batch ?? [])] : [],
      ),
    environment,
    proxy,
    buildLaunch,
    context,
    deps,
    runtime,
    start: () => starter.start(state, 'group-1', attempt.seq),
  };
}

describe('attempt launch snapshots', () => {
  it.each(['spawn', 'cancelled', 'stopping', 'denied'] as const)(
    'includes delayed registry I/O in preparation and closes it exactly once: %s',
    async (outcome) => {
      const f = fixture();
      f.state.run.progressObservations = { v: 1, enqueued: { epoch: 'registry-clock', at: 10 } };
      let time = 100;
      f.deps.observationClock = { epoch: 'registry-clock', now: () => time };
      const specialist = f.state.run.config.specialists.find(
        (s) => s.slug === f.attempt.specialist,
      )!;
      specialist.mcp = { registry: { connection: 'connection', command: '', args: [], env: {} } };
      let finish!: (value: null) => void;
      const lookup = new Promise<null>((resolve) => {
        finish = resolve;
      });
      f.deps.registryProject = { projectFor: vi.fn(() => lookup) };
      f.deps.timings.registryProjectMs = 10000;
      const real = await vi.importActual<
        typeof import('../../../src/feature/runs/services/effects/conversations.ts')
      >('../../../src/feature/runs/services/effects/conversations.ts');
      vi.mocked(startWithRegistryProject).mockImplementationOnce(real.startWithRegistryProject);
      await f.start();
      await vi.waitFor(() =>
        expect(f.stamps().filter((s) => s.fact.kind === 'prepare')).toHaveLength(1),
      );
      expect(f.stamps().filter((s) => s.fact.kind === 'prepare')[0]).toMatchObject({
        at: 100,
        fact: { boundary: 'begin' },
      });
      expect(launchProcess).not.toHaveBeenCalled();
      time = 900;
      if (outcome === 'cancelled') transition(f.state, { kind: 'cancel', group: 'group-1' }, 1500);
      if (outcome === 'stopping') f.context.stopping = true;
      if (outcome === 'denied') vi.mocked(guardProbeInput).mockResolvedValueOnce(false);
      finish(null);
      await vi.waitFor(() =>
        expect(f.stamps().filter((s) => s.fact.kind === 'prepare')).toHaveLength(2),
      );
      const stamps = f.stamps();
      expect(
        stamps.filter((s) => s.fact.kind === 'prepare').map((s) => [s.fact.boundary, s.at]),
      ).toEqual([
        ['begin', 100],
        ['end', 900],
      ]);
      expect(launchProcess).toHaveBeenCalledTimes(outcome === 'spawn' ? 1 : 0);
      // Replay the captured transport events through the real reducer, not just spy order.
      for (const [, event] of f.apply.mock.calls)
        if (event.kind === 'attempt_observation') transition(f.state, event, 2000);
      expect(f.attempt.observations?.durations).toMatchObject({ queue: 90, prepare: 800 });
      expect(f.attempt.observations?.open.filter((s) => s.kind === 'prepare')).toEqual([]);
    },
  );

  it('captures queue dispatch before registry project preparation', async () => {
    const f = fixture();
    f.state.run.progressObservations = {
      v: 1,
      enqueued: { epoch: 'dispatch-clock', at: 50 },
    };
    let time = 100;
    f.deps.observationClock = { epoch: 'dispatch-clock', now: () => time };
    vi.mocked(startWithRegistryProject).mockImplementationOnce(
      async (_deps, _state, _slug, _seq, begin) => {
        time = 500;
        await begin();
      },
    );
    await f.start();
    await vi.waitFor(() =>
      expect(f.stamps()).toContainEqual(
        expect.objectContaining({
          at: 100,
          fact: expect.objectContaining({ kind: 'queue', boundary: 'end' }),
        }),
      ),
    );
  });

  it('does not wire observation parsing or callbacks when observations are off', async () => {
    const f = fixture();
    await f.start();
    expect(f.runtime.createParser).toHaveBeenCalledWith(false);
    const options = vi.mocked(launchProcess).mock.calls[0]![1];
    expect(options).not.toHaveProperty('onObservation');
    expect(options).not.toHaveProperty('onLifecycle');
  });

  it.each(['initial guard', 'materialized guard', 'ready guard', 'writer claim', 'build launch'])(
    'closes preparation exactly once after %s denies or throws, and excludes the retry pause',
    async (path) => {
      const f = fixture();
      f.state.run.progressObservations = { v: 1 };
      let time = 100;
      f.deps.observationClock = { epoch: 'prepare-clock', now: () => time };
      const deny = async () => {
        time = 200;
        return false;
      };
      if (path === 'initial guard') vi.mocked(guardProbeInput).mockImplementationOnce(deny);
      if (path === 'materialized guard') {
        vi.mocked(guardProbeInput).mockResolvedValueOnce(true).mockImplementationOnce(deny);
      }
      if (path === 'ready guard') vi.mocked(readyToLaunch).mockImplementationOnce(deny);
      if (path === 'writer claim') vi.mocked(claimWriter).mockImplementationOnce(deny);
      if (path === 'build launch')
        f.buildLaunch.mockImplementationOnce(() => {
          time = 200;
          throw new Error('launch assembly failed');
        });
      await f.start();
      const boundaries = () =>
        f
          .stamps()
          .filter((stamp) => stamp.fact.kind === 'prepare')
          .map((stamp) => [stamp.fact.boundary, stamp.at]);
      await vi.waitFor(() =>
        expect(boundaries()).toEqual([
          ['begin', 100],
          ['end', 200],
        ]),
      );
      expect(launchProcess).not.toHaveBeenCalled();
      time = 1000;
      await f.start();
      await vi.waitFor(() =>
        expect(boundaries()).toEqual([
          ['begin', 100],
          ['end', 200],
          ['begin', 1000],
          ['end', 1000],
        ]),
      );
      expect(launchProcess).toHaveBeenCalledTimes(1);
      expect(f.runtime.createParser).toHaveBeenCalledWith(true);
    },
  );

  it('does not reread settings that become unreadable after validation', async () => {
    const f = fixture();
    f.runtimeSettings.mockReturnValueOnce(f.settings).mockReturnValue('later parse error');
    await f.start();
    expect(f.runtimeSettings).toHaveBeenCalledTimes(1);
    expect(f.isEnabled).toHaveBeenCalledWith(f.attempt.runtime, f.settings);
    for (const call of f.runtimeFor.mock.calls) expect(call[1]).toEqual(f.settings);
    expect(launchProcess).toHaveBeenCalledTimes(1);
    expect(f.apply).not.toHaveBeenCalled();
  });

  it('settles unreadable settings as a no-spawn exit, not a silent null', async () => {
    const f = fixture();
    f.state.run.singleUnit = {
      v: 1,
      stepId: 'plan',
      unitId: 'unit',
      planRevision: 'p1',
      unitRevision: 'u1',
      inputRev: 'i1',
      budgetMs: 10000,
    };
    f.runtimeSettings.mockReturnValue('invalid runtime settings');
    await f.start();
    expect(f.runtimeSettings).toHaveBeenCalledTimes(1);
    expect(f.apply).toHaveBeenCalledWith(
      f.state,
      expect.objectContaining({
        kind: 'attempt_exited',
        exit: expect.objectContaining({
          writerTreeExited: true,
          failure: { kind: 'spawn', message: 'invalid runtime settings' },
        }),
      }),
    );
    expect(launchProcess).not.toHaveBeenCalled();
    expect(f.runtimeFor).not.toHaveBeenCalled();
  });

  it('uses the validated adapter settings after asynchronous preparation changes the source', async () => {
    const f = fixture();
    const original = structuredClone(f.settings);
    vi.mocked(readyWorkspace).mockImplementationOnce(async () => {
      f.settings.claude.env = { CHANGED: 'later' };
      return '/workspace';
    });
    await f.start();
    for (const call of f.runtimeFor.mock.calls) expect(call[1]).toEqual(original);
    expect(launchProcess).toHaveBeenCalledTimes(1);
  });

  it('passes the same proxy/environment snapshot to preflight, buildLaunch and spawn', async () => {
    const f = fixture();
    let captured: unknown;
    vi.mocked(ensureConversation).mockImplementationOnce(async (_context, prepared) => {
      captured = (prepared as { environment?: NodeJS.ProcessEnv }).environment;
      await Promise.resolve();
      f.environment.BASE = 'after';
      f.proxy.mockReturnValue('http://after');
    });
    await f.start();
    expect(f.proxy).toHaveBeenCalledTimes(1);
    expect(captured).toEqual({
      PATH: '/bin',
      BASE: 'before',
      HTTPS_PROXY: 'http://before',
      HTTP_PROXY: 'http://before',
    });
    expect(f.buildLaunch.mock.calls[0]![0].environment).toBe(captured);
    expect(vi.mocked(launchProcess).mock.calls[0]![1].environment).toBe(captured);
  });
});
