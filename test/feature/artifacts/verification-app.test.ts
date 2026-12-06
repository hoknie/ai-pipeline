import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApplication, type Application } from '../../../src/app/application.ts';
import type {
  VerificationLogDescriptor,
  VerificationLogPage,
  VerificationLogScope,
} from '../../../src/feature/runs/types/index.ts';
import { run, step, group } from '../runs/helpers.ts';
import { observation } from '../runs/verification/helpers.ts';

const apps: Application[] = [];
const directories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const app of apps.splice(0)) await app.stop();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function setup(server = true) {
  const root = mkdtempSync(join(tmpdir(), 'aip-verification-app-'));
  directories.push(root);
  const config = join(root, 'config', 'aip');
  mkdirSync(config, { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  if (server) {
    writeFileSync(
      join(config, 'settings.yaml'),
      'server: { enabled: true, public_url: "https://aip.example.test" }\n',
    );
    writeFileSync(
      join(config, 'access.yaml'),
      `rules:
  - id: own-logs
    effect: allow
    actions: [run.read]
    resource: { author: self }
  - id: project-visible
    effect: allow
    actions: [project.read]
`,
    );
  }
  const fake = resolve(import.meta.dirname, '../../fakes');
  const options = {
    stateDirectory: join(root, 'state'),
    entry: [process.execPath, 'unused.ts'],
    log: () => undefined,
    environment: {
      ...process.env,
      XDG_CONFIG_HOME: join(root, 'config'),
      XDG_STATE_HOME: join(root, 'xdg-state'),
      AIP_CLAUDE_BIN: join(fake, 'claude'),
      AIP_OPENCODE_BIN: join(fake, 'opencode'),
      AIP_CODEX_BIN: join(fake, 'codex'),
      AIP_AGY_BIN: join(fake, 'agy'),
      AIP_KILO_BIN: join(fake, 'kilo'),
      AIP_CLINE_BIN: join(fake, 'cline'),
      AIP_COPILOT_BIN: join(fake, 'copilot'),
      AIP_COPILOT_SANDBOX_BIN: join(fake, 'sandbox'),
    },
  };
  const open = () => {
    const app = createApplication(options);
    apps.push(app);
    return app;
  };
  return { app: open(), open, root };
}

function storeRun(app: Application, id: string, author: string | null = null, finished = false) {
  const state = run(2, { id, author });
  step(state);
  if (finished) {
    state.run.finishedAt = 2000;
    for (const one of state.groups) {
      one.status = 'merged';
      for (const attempt of one.attempts) {
        attempt.status = 'finished';
        attempt.finishedAt = 2000;
      }
    }
  }
  app.services.runs.states.write(state);
  const attempt = group(state).attempts[0]!;
  const scope: VerificationLogScope = {
    runId: id,
    groupId: 'group-1',
    stepId: attempt.stepId,
    unitId: 'unit',
    attemptSeq: attempt.seq,
    generation: attempt.generation,
    invocationId: `invocation-${id}`,
  };
  return { state, scope };
}

async function sealed(app: Application, scope: VerificationLogScope) {
  const id = await app.services.verificationLogs.begin(scope, { secrets: [], redactionSafe: true });
  await app.services.verificationLogs.append(id, 'stderr', Buffer.from('abcdef'));
  return app.services.verificationLogs.seal(id);
}

describe('application protected log integration', () => {
  it('uses real live ABAC for every IPC page and offers no ordinary artifact bypass', async () => {
    const { app } = setup();
    const owner = app.services.identity.users.ensure('owner@example.test', null, false);
    const other = app.services.identity.users.ensure('other@example.test', null, false);
    const { scope } = storeRun(app, 'authorized-run', owner.id);
    const descriptor = await sealed(app, scope);
    const params = { scope, logRef: descriptor.logRef };
    expect(await app.handle({ method: 'verification_log', params }, owner.id)).toEqual(descriptor);
    const first = (await app.handle(
      {
        method: 'verification_log_page',
        params: {
          ...params,
          stream: 'stderr',
          offset: 0,
          limit: 3,
        },
      },
      owner.id,
    )) as VerificationLogPage;
    expect(Buffer.from(first.base64, 'base64').toString()).toBe('abc');
    const second = (await app.handle(
      {
        method: 'verification_log_page',
        params: {
          ...params,
          stream: 'stderr',
          offset: first.nextOffset,
          limit: 3,
        },
      },
      owner.id,
    )) as VerificationLogPage;
    expect(Buffer.from(second.base64, 'base64').toString()).toBe('def');
    expect(second.eof).toBe(true);
    await expect(app.handle({ method: 'verification_log', params }, other.id)).rejects.toThrow(
      'verification log is not available',
    );
    await expect(
      app.handle(
        {
          method: 'verification_log',
          params: { ...params, logRef: '123e4567-e89b-42d3-a456-426614174000' },
        },
        other.id,
      ),
    ).rejects.toThrow('verification log is not available');
    await expect(
      app.handle(
        {
          method: 'verification_log',
          params: { ...params, scope: { ...scope, groupId: 'group-2' } },
        },
        owner.id,
      ),
    ).rejects.toThrow('verification log is not available');
    expect(
      await app.handle(
        { method: 'group_artifacts', params: { runId: scope.runId, group: scope.groupId } },
        owner.id,
      ),
    ).toEqual([]);
    await expect(
      app.handle(
        {
          method: 'artifact',
          params: { runId: scope.runId, group: scope.groupId, id: descriptor.logRef },
        },
        owner.id,
      ),
    ).rejects.toThrow('unknown artifact');
    app.services.identity.users.disable(owner.email);
    await expect(
      app.services.verificationLogs.metadata(`user:${owner.id}`, scope, descriptor.logRef),
    ).rejects.toThrow('verification log is not available');
  });

  it('restricts worker reads to a currently running token and exact attempt/group/generation', async () => {
    const { app } = setup();
    const { state, scope } = storeRun(app, 'worker-run');
    app.services.runs.states.add(state);
    const descriptor = await sealed(app, scope);
    let active = true;
    vi.spyOn(app.services.runs.effects, 'attemptFor').mockImplementation((token) =>
      active && token === 'live-token'
        ? { run: scope.runId, group: scope.groupId, seq: scope.attemptSeq }
        : undefined,
    );
    const params = { scope, logRef: descriptor.logRef, token: 'live-token' };
    expect(await app.handle({ method: 'verification_log', params })).toEqual(descriptor);
    const publication = (await app.handle({
      method: 'artifact_publish',
      params: {
        token: 'live-token',
        fileName: descriptor.logRef,
        content: 'ordinary replacement',
      },
    })) as { id: string };
    expect(publication.id).not.toBe(descriptor.logRef);
    expect(await app.services.verificationLogs.verify(descriptor)).toBe(true);
    for (const changed of [
      { groupId: 'group-2' },
      { attemptSeq: scope.attemptSeq + 1 },
      { generation: (scope.generation ?? 0) + 1 },
    ]) {
      await expect(
        app.handle({
          method: 'verification_log',
          params: { ...params, scope: { ...scope, ...changed } },
        }),
      ).rejects.toThrow('verification log is not available');
    }
    active = false;
    await expect(
      app.handle({
        method: 'verification_log_page',
        params: { ...params, stream: 'stderr', offset: 3, limit: 3 },
      }),
    ).rejects.toThrow('verification log is not available');
    await expect(
      app.handle({
        method: 'artifact_publish',
        params: { token: 'live-token', fileName: descriptor.logRef, content: 'replace' },
      }),
    ).rejects.toThrow();
    expect(await app.services.verificationLogs.verify(descriptor)).toBe(true);
  });

  it('startup retains uncached historical runs and coordinated sweep deletes only removed runs', async () => {
    const { app, open, root } = setup(false);
    let descriptor!: VerificationLogDescriptor;
    for (let index = 0; index < 12; index++) {
      const { state, scope } = storeRun(app, `historical-${index}`, null, true);
      if (index === 0) {
        descriptor = await sealed(app, scope);
        const { invocationId, ...header } = scope;
        const { start } = observation();
        state.verificationReceipts = [
          {
            ...start,
            ...header,
            id: 'historical-intent',
            provenance: { ...start.provenance, invocationId },
            logRef: descriptor.logRef,
            status: 'running',
            completion: null,
          },
        ];
        app.services.runs.states.write(state);
      }
    }
    expect(app.services.runs.states.all()).toHaveLength(0);
    expect(app.services.runs.reads.persistedIds()).toHaveLength(12);
    expect(app.services.runs.reads.persistedLogRefs()).toEqual([descriptor.logRef]);
    const sealedOrphan = await sealed(app, descriptor.scope);
    const orphan = await app.services.verificationLogs.begin(descriptor.scope, {
      secrets: [],
      redactionSafe: true,
    });
    await app.services.verificationLogs.append(orphan, 'stdout', Buffer.from('temporary'));
    await app.stop();
    apps.splice(apps.indexOf(app), 1);
    const restarted = open();
    expect(restarted.services.runs.states.all()).toHaveLength(0);
    await restarted.start();
    expect(await restarted.services.verificationLogs.verify(descriptor)).toBe(true);
    expect(await restarted.services.verificationLogs.verify(sealedOrphan)).toBe(false);
    expect(
      existsSync(
        join(root, 'state', 'verification-logs', descriptor.scope.runId, `${orphan}_stdout_0`),
      ),
    ).toBe(false);
    // Retry/clean and cache membership do not control retention; the persisted run does.
    await restarted.services.artifacts.sweep();
    expect(await restarted.services.verificationLogs.verify(descriptor)).toBe(true);
    restarted.database.prepare('DELETE FROM runs WHERE id = ?').run(descriptor.scope.runId);
    await restarted.services.artifacts.sweep();
    expect(await restarted.services.verificationLogs.verify(descriptor)).toBe(false);
    expect(existsSync(join(root, 'state', 'verification-logs', descriptor.scope.runId))).toBe(
      false,
    );
    expect(restarted.services.runs.reads.persistedIds()).toHaveLength(11);
  });
});
