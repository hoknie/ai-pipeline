import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApplication } from '../../src/app/application.ts';
import { startDaemon, type RunningDaemon } from '../../src/app/index.ts';

// An explicitly empty environment must not fall back to the user's real home.
vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>();
  return { ...os, homedir: () => join(os.tmpdir(), 'feature-flags-empty-home') };
});

let base: string;
const running = new Set<RunningDaemon>();

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'aip-flags-')));
  vi.stubEnv('HOME', join(base, 'home'));
  vi.stubEnv('XDG_CONFIG_HOME', join(base, 'config'));
  vi.stubEnv('XDG_STATE_HOME', join(base, 'xdg-state'));
  for (const provider of ['CLAUDE', 'OPENCODE', 'AGY', 'CODEX', 'KILO', 'CLINE', 'COPILOT']) {
    vi.stubEnv(`AIP_${provider}_BIN`, join(process.cwd(), 'test', 'fakes', provider.toLowerCase()));
  }
});

afterEach(async () => {
  try {
    for (const daemon of running) await daemon.close();
  } finally {
    running.clear();
    vi.unstubAllEnvs();
    rmSync(base, { recursive: true, force: true });
  }
});

async function launch(name: string, environment?: NodeJS.ProcessEnv) {
  const daemon = await startDaemon({
    stateDirectory: join(base, name),
    entry: [process.execPath, 'unused'],
    ...(environment === undefined ? {} : { environment }),
  });
  running.add(daemon);
  return daemon;
}

describe('daemon feature flag snapshot', () => {
  it.each([
    [undefined, false],
    ['yes', false],
    ['0', false],
    ['1', true],
    [' True ', true],
  ])('publishes only the improvements opt-in for %j', async (value, enabled) => {
    const daemon = await launch('improvements', {
      ...process.env,
      EXPERIMENTAL_IMPROVEMENTS: value,
      EXPERIMENTAL_PRIVATE_FLAG: '1',
      PRIVATE_CREDENTIAL: 'must-not-be-published',
    });
    const app = daemon.application;
    const ping = await app.handle({ method: 'ping', params: {} });
    expect(ping).toMatchObject({ improvementsEnabled: enabled });
    expect(JSON.stringify(ping)).not.toMatch(/PRIVATE|EXPERIMENTAL|must-not-be-published/);
    expect(app.services.improvements.probes !== undefined).toBe(enabled);
  });

  it('keeps improvements isolated and changes availability only after restart', async () => {
    const environment = { ...process.env, EXPERIMENTAL_IMPROVEMENTS: '1' };
    const enabled = await launch('improvements-on', environment);
    environment.EXPERIMENTAL_IMPROVEMENTS = 'false';
    const disabled = await launch('improvements-off', environment);
    expect(await enabled.application.handle({ method: 'ping', params: {} })).toMatchObject({
      improvementsEnabled: true,
    });
    expect(await disabled.application.handle({ method: 'ping', params: {} })).toMatchObject({
      improvementsEnabled: false,
    });
    await enabled.close();
    running.delete(enabled);
    const restarted = await launch('improvements-on', environment);
    expect(await restarted.application.handle({ method: 'ping', params: {} })).toMatchObject({
      improvementsEnabled: false,
    });
  });

  it('uses the injected environment, isolates instances and refreshes only after restart', async () => {
    vi.stubEnv('EXPERIMENTAL_PREVIEW', '0');
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      EXPERIMENTAL_PREVIEW: '1',
      EXPERIMENTAL_FAST_V2: '0',
    };
    const enabled = await launch('enabled', environment);
    expect(enabled.application.featureFlags.isEnabled('PREVIEW')).toBe(true);

    delete environment.EXPERIMENTAL_PREVIEW;
    environment.EXPERIMENTAL_FAST_V2 = 'true';
    const disabled = await launch('disabled', environment);
    expect(enabled.application.featureFlags.isEnabled('PREVIEW')).toBe(true);
    expect(enabled.application.featureFlags.isEnabled('FAST_V2')).toBe(false);
    expect(disabled.application.featureFlags.isEnabled('PREVIEW')).toBe(false);
    expect(disabled.application.featureFlags.isEnabled('FAST_V2')).toBe(true);

    await enabled.close();
    running.delete(enabled);
    const restarted = await launch('enabled', environment);
    expect(restarted.application.featureFlags.isEnabled('PREVIEW')).toBe(false);
    expect(restarted.application.featureFlags.isEnabled('FAST_V2')).toBe(true);
  });

  it('defaults to process.env but respects an explicitly empty environment', async () => {
    vi.stubEnv('EXPERIMENTAL_PREVIEW', ' True ');
    const daemon = await launch('process');
    expect(daemon.application.featureFlags.isEnabled('PREVIEW')).toBe(true);
    vi.stubEnv('EXPERIMENTAL_PREVIEW', 'false');
    expect(daemon.application.featureFlags.isEnabled('PREVIEW')).toBe(true);

    vi.stubEnv('EXPERIMENTAL_PREVIEW', 'true');
    // Construct through the same composition root; no discovery/startup is needed here.
    mkdirSync(join(base, 'empty'));
    const empty = createApplication({
      stateDirectory: join(base, 'empty'),
      entry: [process.execPath, 'unused'],
      environment: {},
    });
    try {
      expect(empty.featureFlags.isEnabled('PREVIEW')).toBe(false);
    } finally {
      await empty.stop();
    }
  });
});
