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
import { ensureConversation } from '../../../src/feature/runs/services/effects/conversations.ts';
import { run, step, runningAttempt } from './helpers.ts';

vi.mock('../../../src/feature/agents/services/index.ts', async (original) => ({
  ...(await original<object>()),
  launchProcess: vi.fn(() => ({})),
}));
vi.mock('../../../src/feature/runs/services/effects/conversations.ts', async (original) => ({
  ...(await original<object>()),
  ensureConversation: vi.fn(),
  startWithRegistryProject: (
    _deps: unknown,
    _state: unknown,
    _slug: string,
    _seq: number,
    begin: () => Promise<void>,
  ) => begin(),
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
  ) => begin({ directory: null, warnings: [] }),
}));
vi.mock('../../../src/feature/runs/services/effects/conversations/observe.ts', () => ({
  observeAttempt: vi.fn(),
}));
vi.mock('../../../src/feature/runs/services/effects/prepare/probe-input.ts', () => ({
  guardProbeInput: async () => true,
  readyToLaunch: async () => true,
}));
vi.mock('../../../src/feature/runs/services/effects/unit/runtime.ts', () => ({
  claimWriter: async () => true,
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
    createParser: vi.fn(),
  };
  const runtimeFor = vi.fn((_name: string, _settings: RuntimeSettings) => runtime);
  const isEnabled = vi.fn(() => true);
  const apply = vi.fn().mockResolvedValue(undefined);
  const environment = { PATH: '/bin', BASE: 'before' };
  const proxy = vi.fn(() => 'http://before');
  const deps = {
    config: { runtimeSettings },
    agents: { runtimeFor, isEnabled },
    environment,
    network: { proxy },
    context: { apply, save: vi.fn() },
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
    running: { issueToken: () => 'token', add: vi.fn() },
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
    environment,
    proxy,
    buildLaunch,
    start: () => starter.start(state, 'group-1', attempt.seq),
  };
}

describe('attempt launch snapshots', () => {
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
