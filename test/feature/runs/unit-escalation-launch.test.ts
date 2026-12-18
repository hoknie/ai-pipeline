import { expect, it } from 'vitest';
import { createOpencodeRuntime } from '../../../src/feature/agents/clients/opencode/runtime.ts';
import {
  refreshSpecialists,
  specialistsOf,
} from '../../../src/feature/agents/types/permissions.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { captureUnitEscalation } from '../../../src/feature/runs/types/unit/escalation.ts';
import { resolveUnitEscalation } from '../../../src/feature/runs/types/unit/resolve-escalation.ts';
import {
  escalationLaunchOptions,
  launchProfile,
  prepareProfile,
} from '../../../src/feature/runs/services/effects/prepare/escalation.ts';
import type {
  EffectDependencies,
  Prepared,
} from '../../../src/feature/runs/services/effects/context.ts';
import { group, runningAttempt, step } from './helpers.ts';
import { failures, setup } from './progress-recovery-helpers.ts';
import { temporaryStorage } from '../storage.ts';
import type { ResolvedConfig } from '../../../src/feature/swarm-config/types/index.ts';

function fixture(runtime: 'claude' | 'opencode' = 'opencode') {
  const state = setup('enforce');
  const { run } = state;
  run.provider = 'zai';
  const candidate = run.config.specialists.find((s) => s.slug === 'strong')!;
  Object.assign(candidate, { runtimeChain: 'repair', permissions: 'full', queue: true });
  run.config.specialists.find((s) => s.slug === 'coder')!.allowCommands = ['npm test'];
  run.config.runtimes[runtime].enabled = true;
  run.config.runtimes[runtime].command = process.execPath;
  run.config.providers = ['openai', 'zai'].map((slug) => ({
    slug,
    name: slug,
    level: 'project',
    enabled: true,
    models: {},
    access: [
      { kind: 'cli', enabled: true, models: {}, runtime: slug === 'zai' ? runtime : 'opencode' },
    ],
  }));
  run.config.chains = [
    {
      name: 'Repair',
      slug: 'repair',
      level: 'project',
      mode: 'by_provider',
      enabled: true,
      runtimes: run.config.providers
        .filter(({ slug }) => runtime !== 'claude' || slug === 'zai')
        .map(({ slug }) => ({
          runtime,
          provider: slug,
          model: runtime === 'claude' ? 'strong' : `${slug}/strong`,
          enabled: true,
        })),
    },
  ];
  run.unitEscalation = captureUnitEscalation(
    { v: 1, candidates: ['strong'], maxPerUnit: 1, maxPerStep: 1, returnPolicy: 'after_repair' },
    run.config,
    run.pipeline,
    'code',
    true,
  );
  return state;
}

it.each([
  ['provider absent', 'no authorized route for provider zai'],
  ['provider disabled', 'provider disabled: zai'],
  ['access absent', 'no enabled CLI access'],
  ['access disabled', 'no enabled CLI access'],
  ['other runtime', 'no enabled CLI access'],
  ['api access', 'no enabled CLI access'],
  ['command', 'command overrides'],
  ['endpoint', 'endpoint overrides'],
  ['args', 'extra arguments'],
] as const)('rejects Claude %s in frozen and live authorization', (change, reason) => {
  const { run } = fixture('claude');
  const selection = { sourceRuntime: 'claude' };
  const allowed = resolveUnitEscalation(run, 0, run.config, selection);
  expect(allowed).toHaveProperty('choice', {
    runtime: 'claude',
    model: 'strong',
    provider: 'zai',
    chainIndex: 0,
  });
  if ('reason' in allowed) throw new Error(allowed.reason);
  for (const phase of ['live', 'snapshot'] as const) {
    const live = structuredClone(run.config);
    const config = phase === 'live' ? live : run.unitEscalation!.availability!;
    const owner = config.providers.find((p) => p.slug === 'zai')!;
    const access = owner.access[0]!;
    switch (change) {
      case 'provider absent':
        config.providers = config.providers.filter((p) => p !== owner);
        break;
      case 'provider disabled':
        owner.enabled = false;
        break;
      case 'access absent':
        owner.access = [];
        break;
      case 'access disabled':
        access.enabled = false;
        break;
      case 'other runtime':
        Object.assign(access, { runtime: 'opencode' });
        break;
      case 'api access':
        owner.access = [{ kind: 'api', enabled: true, models: {} }];
        break;
      case 'command':
        Object.assign(access, { command: 'secret-command' });
        break;
      case 'endpoint':
        Object.assign(access, {
          endpoint: { baseUrl: 'https://secret-host.invalid', keyEnv: 'SECRET_KEY' },
        });
        break;
      case 'args':
        Object.assign(access, { args: ['secret-argument'] });
        break;
    }
    const denied = resolveUnitEscalation(run, 0, live, { ...selection, exact: allowed.choice });
    expect(denied).toEqual({ reason: expect.stringContaining(reason) });
    expect(JSON.stringify(denied)).not.toContain('secret-');
  }
});

it.each([
  ['same stock CLI', true],
  ['different model roles', true],
  ['empty argv', true],
  ['command only', true],
  ['args only', true],
  ['provider disabled', true],
  ['stock access after gateway', true],
  ['explicit gateway only', false],
  ['CLI access disabled', false],
  ['API only', false],
  ['other runtime', false],
  ['access absent', false],
] as const)(
  'checks all Claude account claims, independently of pin and exact route: %s',
  (change, ambiguous) => {
    for (const phase of ['snapshot', 'live'] as const) {
      const { run } = fixture('claude');
      const selected = resolveUnitEscalation(run, 0);
      if ('reason' in selected) throw new Error(selected.reason);
      const live = structuredClone(run.config);
      const config = phase === 'live' ? live : run.unitEscalation!.availability!;
      const other = config.providers.find((p) => p.slug === 'openai')!;
      const stock = { kind: 'cli', runtime: 'claude', enabled: true, models: {} } as const;
      const gateway = {
        ...stock,
        endpoint: { baseUrl: 'https://gateway.invalid', keyEnv: 'SECRET_KEY' },
      };
      other.access = [stock];
      switch (change) {
        case 'different model roles':
          other.models = { repair: { model: 'other-model' } };
          break;
        case 'empty argv':
          other.access = [{ ...stock, args: [] }];
          break;
        case 'command only':
          other.access = [{ ...stock, command: 'other-command' }];
          break;
        case 'args only':
          other.access = [{ ...stock, args: ['--verbose'] }];
          break;
        case 'provider disabled':
          other.enabled = false;
          break;
        case 'stock access after gateway':
          other.access = [gateway, stock];
          break;
        case 'explicit gateway only':
          other.access = [gateway];
          break;
        case 'CLI access disabled':
          other.access = [{ ...stock, enabled: false }];
          break;
        case 'API only':
          other.access = [{ kind: 'api', enabled: true, models: {} }];
          break;
        case 'other runtime':
          other.access = [{ ...stock, runtime: 'opencode' }];
          break;
        case 'access absent':
          other.access = [];
          break;
      }
      for (const pin of ['zai', null]) {
        run.provider = pin;
        for (const exact of [undefined, selected.choice]) {
          const result = resolveUnitEscalation(run, 0, live, { exact });
          expect(result).toEqual(
            ambiguous
              ? { reason: expect.stringContaining('ambiguous Claude provider access') }
              : selected,
          );
        }
      }
    }
  },
);

it('does not infer a Claude provider from the model or replace a changed exact item', () => {
  const { run } = fixture('claude');
  const stored = run.unitEscalation!.chains[0]!.runtimes[0]!;
  const live = run.config.chains[0]!.runtimes[0]!;
  stored.model = live.model = 'openai/strong';
  const selected = resolveUnitEscalation(run, 0);
  expect(selected).toHaveProperty('choice.provider', 'zai');
  if ('reason' in selected) throw new Error(selected.reason);
  live.model = 'changed';
  expect(resolveUnitEscalation(run, 0, run.config, { exact: selected.choice })).toEqual({
    reason: 'Unit escalation chain item disabled or unavailable',
  });
  live.model = stored.model;
  delete stored.provider;
  delete live.provider;
  expect(resolveUnitEscalation(run, 0)).toEqual({
    reason: 'Unit escalation has no authorized route for provider zai',
  });
  run.provider = null;
  const unpinned = resolveUnitEscalation(run, 0);
  expect(unpinned).toHaveProperty('choice.model', 'openai/strong');
  expect(unpinned).not.toHaveProperty('choice.provider', expect.any(String));
  // Dropping the provider label must not hide conflicting account declarations.
  Object.assign(run.config.providers[0]!.access[0]!, { runtime: 'claude' });
  expect(resolveUnitEscalation(run, 0)).toEqual({
    reason: expect.stringContaining('ambiguous Claude provider access'),
  });
});

it.each([
  ['item', 'chain item disabled or unavailable'],
  ['runtime', 'runtime disabled: opencode'],
  ['project', 'candidate is unavailable in this project'],
  ['provider', 'provider disabled: zai'],
  ['route', 'no enabled CLI access for its provider'],
  ['foreign-model', 'no authorized route for provider zai'],
] as const)(
  'explains %s before dispatch even with an enabled foreign first/default',
  (denial, reason) => {
    const state = fixture();
    const config = state.run.config;
    if (denial === 'item') config.chains[0]!.runtimes[1]!.enabled = false;
    if (denial === 'runtime') config.runtimes.opencode.enabled = false;
    if (denial === 'provider') config.providers[1]!.enabled = false;
    if (denial === 'project')
      config.specialists = config.specialists.filter((s) => s.slug !== 'strong');
    if (denial === 'route') config.providers[1]!.access[0]!.enabled = false;
    if (denial === 'foreign-model') {
      // This models an inconsistent provider/model pair in the snapshot, not an edit
      // that simply removed the original item from the live allowlist.
      state.run.unitEscalation!.chains[0]!.runtimes[1]!.model = 'openai/strong';
      config.chains[0]!.runtimes[1]!.model = 'openai/strong';
    }
    expect(resolveUnitEscalation(state.run, 0)).toMatchObject({
      reason: expect.stringContaining(reason),
    });
    failures(state);
    expect(step(state)).toEqual([]);
    expect(group(state).attempts.some((a) => a.specialist === 'strong')).toBe(false);
  },
);

it.each([
  [{ command: 'secret-command' }, 'command overrides'],
  [{ endpoint: 'https://secret-endpoint.invalid' }, 'endpoint overrides'],
  [{ args: ['secret-argument'] }, 'extra arguments'],
] as const)(
  'explains unsupported CLI access settings without their values (%#)',
  (override, reason) => {
    const { run } = fixture();
    run.provider = null;
    const first = run.config.providers[0]!.access[0]!;
    const second = run.config.providers[1]!.access[0]!;
    // An unavailable first item must not hide another authorized route; its reason
    // must also not replace the denial of a *different*, already selected item.
    Object.assign(first, { endpoint: 'https://secret-unrelated.invalid' });
    const available = resolveUnitEscalation(run, 0);
    expect(available).toHaveProperty('choice.chainIndex', 1);
    if ('reason' in available) throw new Error(available.reason);
    Object.assign(second, override);
    const denied = resolveUnitEscalation(run, 0, run.config, { exact: available.choice });
    expect(denied).toEqual({ reason: expect.stringContaining(reason) });
    expect(JSON.stringify(denied)).not.toContain('secret-');
  },
);

it.each([
  [
    'provider',
    (config: ResolvedConfig, enabled: boolean) => {
      config.providers[1]!.enabled = enabled;
    },
  ],
  [
    'access',
    (config: ResolvedConfig, enabled: boolean) => {
      config.providers[1]!.access[0]!.enabled = enabled;
    },
  ],
  [
    'runtime',
    (config: ResolvedConfig, enabled: boolean) => {
      config.runtimes.opencode.enabled = enabled;
    },
  ],
] as const)('never grants %s enabled only after creation and SQLite reload', (name, set) => {
  for (const enabled of [false, true]) {
    // The frozen policy is insert-only, as it is for distinct real runs.
    const db = temporaryStorage();
    try {
      const state = fixture();
      Object.assign(
        state.run.config.specialists.find((s) => s.slug === 'strong')!,
        {
          runtimeChain: null,
          runtime: 'opencode',
          model: 'zai/strong',
        },
      );
      set(state.run.config, enabled);
      state.run.unitEscalation = captureUnitEscalation(
        {
          v: 1,
          candidates: ['strong'],
          maxPerUnit: 1,
          maxPerStep: 1,
          returnPolicy: 'after_repair',
        },
        state.run.config,
        state.run.pipeline,
        'code',
        true,
      );
      db.runs.saveRun(state);
      const refreshed = structuredClone(state.run.config);
      set(refreshed, true);
      refreshSpecialists(state.run.config, specialistsOf(refreshed));
      // Runtime command settings are independently loaded, not part of specialist refresh.
      if (name === 'runtime') state.run.config.runtimes = refreshed.runtimes;
      db.runs.saveRun(state);
      const loaded = db.runs.loadRun(state.run.id)!.run;
      expect('choice' in resolveUnitEscalation(loaded, 0)).toBe(enabled);
      const live = structuredClone(refreshed);
      set(live, false);
      expect(resolveUnitEscalation(loaded, 0, live)).toHaveProperty('reason');
    } finally {
      db.database.close();
    }
  }
});

it('binds the real adapter arguments, tools and session; rechecks a changed project before spawn', async () => {
  const state = fixture();
  const { scope } = failures(state);
  transition(
    state,
    {
      kind: 'attempt_exited',
      group: scope.groupId,
      seq: scope.attemptSeq,
      exit: {
        sessionId: null,
        usage: { inputTokens: 1, outputTokens: 1 },
        failure: null,
        outsideChanges: [],
        writerTreeExited: true,
        writerElapsedMs: 20,
      },
    },
    1820,
  );
  expect(step(state, 1821)).toHaveLength(1);
  const attempt = runningAttempt(state);
  const live = structuredClone(state.run.config);
  const runtime = createOpencodeRuntime(process.execPath);
  let projectEnabled = true;
  const deps = {
    escalationProjectEnabled: () => projectEnabled,
    config: { load: () => live, runtimeSettings: () => live.runtimes },
    environment: { PATH: '' },
    agents: { runtimeFor: () => runtime, isEnabled: () => true },
  } as unknown as EffectDependencies;
  const specialist = launchProfile(deps, state, group(state), attempt)!;
  if (typeof specialist === 'string') throw new Error(specialist);
  expect(specialist).toMatchObject({ slug: 'strong', queue: false, permissions: 'edit' });
  const prepared = {
    state,
    group: group(state),
    attempt,
    escalationProfile: specialist,
    runtimeSettings: live.runtimes,
  } as Prepared;
  const launch = runtime.buildLaunch({
    specialist: { ...specialist, model: attempt.model },
    input: attempt.input,
    worktree: '/no-project',
    attemptDirectory: '/no-attempt',
    environment: { HOME: '/no-home' },
    workerCommand: ['fake-worker'],
    sessionId: 'fresh',
    resumeSession: attempt.resumeSession,
    claudeEditMode: 'allowlist',
    claudeMcp: 'isolated',
    claudeSettings: 'isolated',
    ...escalationLaunchOptions(deps, prepared),
  });
  expect(launch.args).toContain('zai/strong');
  expect(launch.args).not.toContain('--auto');
  expect(launch.args).not.toContain('-s');
  const agent = JSON.parse(launch.files[0]!.content).agent['aip-strong'];
  expect(agent.permission).toMatchObject({
    '*': 'deny',
    bash: { '*': 'deny', 'npm test': 'allow' },
    webfetch: 'deny',
  });
  projectEnabled = false;
  expect(() => escalationLaunchOptions(deps, prepared)).toThrow(/project disabled or unavailable/);
  projectEnabled = true;
  live.providers[1]!.enabled = false;
  const reason = 'Unit escalation provider disabled: zai';
  expect(() => escalationLaunchOptions(deps, prepared)).toThrow(reason);
  await prepareProfile(deps, state, group(state), attempt, async (failure) => {
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: scope.groupId,
        seq: attempt.seq,
        exit: { sessionId: null, usage: null, outsideChanges: [], writerTreeExited: true, failure },
      },
      1822,
    );
  });
  expect(group(state).singleUnit?.continuation?.stopReason).toContain(reason);
});

it('a bare model cannot hide its disabled provider behind a modelPrefix alias', () => {
  const { run } = fixture();
  run.provider = null;
  const owner = run.config.providers[1]!;
  owner.slug = 'external';
  owner.enabled = false;
  Object.assign(owner.access[0]!, { modelPrefix: 'svc' });
  const current = run.config.specialists.find((s) => s.slug === 'strong')!;
  Object.assign(current, { runtimeChain: null, model: 'svc/m' });
  Object.assign(run.unitEscalation!.candidates[0]!, current);
  expect(resolveUnitEscalation(run, 0)).toHaveProperty('reason');
});

it.each([
  ['coder', false, 0],
  ['coder', true, 1],
  ['strong', false, 1],
] as const)(
  'keeps candidate chain history local (%s, first held %s)',
  (specialist, held, index) => {
    const state = fixture();
    state.run.provider = null;
    state.run.config.chains[0]!.mode = 'on_error';
    state.run.unitEscalation!.chains[0]!.mode = 'on_error';
    const previous = runningAttempt(state);
    const selection = {
      attempts: [{ ...previous, status: 'failed' as const, specialist, chainIndex: 0 }],
      stepIndex: previous.stepIndex,
      holds: held ? new Map([['provider:openai', 3000]]) : new Map<string, number>(),
    };
    expect(resolveUnitEscalation(state.run, 0, state.run.config, selection)).toHaveProperty(
      'choice.chainIndex',
      index,
    );
  },
);
