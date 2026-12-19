import { z } from 'zod';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { ObservationsView } from '../../src/feature/runs/types/index.ts';
import type { startWebServer } from '../../src/presentation/web/index.ts';
import { git, type Harness } from './harness.ts';
import { progressConfig } from './managed-checks-helpers.ts';

export const evidenceConfig = progressConfig
  .replace(
    '    feature:\n',
    '    ordinary:\n      steps: [{ id: plan, specialist: plan }]\n    feature:\n',
  )
  .replace('plan: { name: Planner,', 'plan: { permissions: read, name: Planner,')
  .replace(
    'checks: [{ id: gate,',
    'checks: [{ id: target, command: npm test, scope: target, source: fixture, revision: v1, argv: [npm, test], cwd: . }, { id: gate,',
  );

/** Use real server-mode login/authz, not a browser-side replacement for permissions. */
export async function evidencePanel(h: Harness, startWeb: typeof startWebServer, assets?: string) {
  const probe = createServer();
  const port = await new Promise<number>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as AddressInfo).port;
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
  const base = `http://127.0.0.1:${port}/`;
  const origin = new URL(base).origin;
  // Server-mode run creation resolves the remote's default ref. Keep it local.
  const remote = join(h.state, 'acceptance-origin.git');
  git(h.repo, 'clone', '--quiet', '--bare', '.', remote);
  git(h.repo, 'remote', 'add', 'origin', remote);
  const directory = join(h.environment.XDG_CONFIG_HOME!, 'aip');
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, 'settings.yaml'),
    `server: { enabled: true, public_url: '${origin}', default_role: viewer }\n`,
  );
  await h.call('repository_add', { path: h.repo });
  const web = await startWeb({
    socket: h.socket,
    host: '127.0.0.1',
    port,
    repository: h.repo,
    stateDirectory: h.state,
    server: { publicUrl: origin, trustedProxies: [] },
    ...(assets ? { assets } : {}),
  });
  const signIn = async (role: 'reader' | 'operator') => {
    const link = (await h.call('login_link_create', {
      email: `${role}@p10.example`,
      admin: role === 'operator',
    })) as { url: string };
    const login = await fetch(link.url, { redirect: 'manual' });
    assert.equal(login.status, 302, 'temporary acceptance account must sign in');
    const cookie = login.headers.getSetCookie().find((value) => value.startsWith('aip_session='));
    assert(cookie, 'login did not set a session');
    const value = cookie.slice('aip_session='.length).split(';')[0]!;
    return {
      cookie: { name: 'aip_session', value, url: base },
      request: async (path: string, body?: object, method = body ? 'POST' : 'GET') => {
        const response = await fetch(new URL(path, base), {
          method,
          headers: {
            cookie: `aip_session=${value}`,
            ...(body ? { origin, 'content-type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        return { status: response.status, data: await response.json() };
      },
    };
  };
  return { base, web, signIn };
}

export type EvidenceSession = Awaited<
  ReturnType<Awaited<ReturnType<typeof evidencePanel>>['signIn']>
>;

export async function operatorView(actor: EvidenceSession, path: string) {
  const result = await actor.request(`${path}/observations`);
  assert.equal(result.status, 200);
  const view = (result.data as ObservationsView).managed;
  assert(view);
  return view;
}

export async function readerCannotPause(reader: EvidenceSession, path: string, revision: number) {
  const view = await operatorView(reader, path);
  assert.deepEqual(view.actions, []);
  const denied = await reader.request(`${path}/operator`, {
    key: 'reader-pause',
    action: 'pause',
    expectedRevision: revision,
  });
  assert.equal(denied.status, 403);
  return denied.status;
}

export async function protectedCommands(
  operator: EvidenceSession,
  path: string,
  previousRevision: number,
) {
  const view = await operatorView(operator, path);
  assert(view.revision > previousRevision);
  assert(
    !view.actions.includes('continue') &&
      !view.actions.includes('rerun') &&
      !view.actions.includes('strategy'),
  );
  assert(view.actions.includes('pause'), 'protected stop does not disable unrelated pause');
  const failure = z.object({ error: z.string() });
  const savedIntent = { key: 'old-pause', action: 'pause', expectedRevision: previousRevision };
  const stale = await operator.request(`${path}/operator`, savedIntent);
  assert.equal(stale.status, 400);
  assert.match(failure.parse(stale.data).error, /revision is stale/);
  const denied = await operator.request(`${path}/operator`, {
    key: 'protected-continue',
    action: 'continue',
    expectedRevision: view.revision,
  });
  assert.equal(denied.status, 409);
  assert.match(failure.parse(denied.data).error, /continue is not available/);
  assert.equal((await operatorView(operator, path)).revision, view.revision);
  const pause = { key: 'fresh-pause', action: 'pause', expectedRevision: view.revision };
  const response = await operator.request(`${path}/operator`, pause);
  const ack = {
    ...response,
    data: z.looseObject({ revision: z.number().int() }).parse(response.data),
  };
  assert.equal(ack.status, 200);
  assert.equal(ack.data.revision, view.revision + 1);
  return { previousRevision, stale: stale.status, protected: denied.status, pause, ack };
}
