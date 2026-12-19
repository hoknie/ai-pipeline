import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { worktreePath } from '../../src/feature/runs/services/index.ts';
import type { ObservationsView } from '../../src/feature/runs/types/index.ts';
import { observeGit, type GitCall } from '../../src/platform/git/index.ts';
import { request } from '../../src/presentation/ipc/client/index.ts';
import type { ParamsOf } from '../../src/presentation/ipc/contract/index.ts';
import { git, until, type Harness } from './harness.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation } from './managed-checks-helpers.ts';

const clean = { total: 0, staged: 0, unstaged: 0, untracked: 0 };
const privateName = 'internal\n🛠-path.txt';
const privateBody = 'do not leak live bytes';

beforeEach(() => {
  // The in-process Git port uses this process's environment. A user's clean
  // filter (e.g. LFS) would correctly make the sample unavailable.
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

async function readyImplementation(h: Harness, groups = 1) {
  const held = await heldImplementation(h, groups, true);
  await until('initial fake session and usage are persisted', () =>
    held.state.groups.every((group) => {
      const attempt = group.attempts.at(-1);
      return (
        !!attempt?.sessionId &&
        attempt.observations?.activity.input_tokens === 5 &&
        attempt.usage?.inputTokens === 5
      );
    }),
  );
  return held;
}

function read(h: Harness, params: ParamsOf<'run_observations'>): Promise<ObservationsView> {
  return h.call('run_observations', params) as Promise<ObservationsView>;
}

function indexOf(tree: string) {
  const index = resolve(tree, git(tree, 'rev-parse', '--git-path', 'index'));
  return { bytes: readFileSync(index), mtime: statSync(index).mtimeMs };
}

it('dates a counts-only sample of exactly the selected group without writing index, HEAD or state', async () => {
  const now = 1_000_000;
  const fixture = await executionFixture(undefined, null, { now: () => now });
  const { h } = fixture;
  try {
    const { state, group, attempt } = await readyImplementation(h, 2);
    const other = state.groups[1]!;
    const tree = worktreePath(state, group);
    const scope = { runId: state.run.id, group: group.slug, step: 'code' };
    const initial = await read(h, scope);
    expect(initial.managed?.liveDiff).toEqual({ readAt: now, counts: clean });

    writeFileSync(join(tree, 'lib.ts'), 'staged replacement\n');
    git(tree, 'add', '--', 'lib.ts'); // Arrange a staged fixture; the query must not stage.
    writeFileSync(join(tree, 'lib.ts'), 'unstaged replacement\n');
    writeFileSync(join(tree, privateName), privateBody);
    const index = indexOf(tree);
    const head = git(tree, 'rev-parse', 'HEAD');
    const live = await read(h, scope);
    expect(live.managed?.liveDiff).toEqual({
      readAt: now,
      counts: { total: 2, staged: 1, unstaged: 1, untracked: 1 },
    });
    expect(JSON.stringify(live)).not.toContain(JSON.stringify(privateName).slice(1, -1));
    expect(JSON.stringify(live)).not.toContain(privateBody);
    expect(live.managed?.units).toEqual(initial.managed?.units);
    expect(live.managed?.revision).toBe(initial.managed?.revision);
    expect((await read(h, { ...scope, group: other.slug })).managed?.liveDiff?.counts).toEqual(
      clean,
    );
    expect((await read(h, { ...scope, attempt: attempt.seq })).managed).not.toHaveProperty(
      'liveDiff',
    );
    expect((await read(h, { ...scope, step: 'review' })).managed).toBeUndefined();
    await expect(read(h, { ...scope, group: 'not-the-group' })).rejects.toThrow(/scope not found/);

    expect(indexOf(tree)).toEqual(index);
    expect(git(tree, 'rev-parse', 'HEAD')).toBe(head);
    expect(readFileSync(join(tree, 'lib.ts'), 'utf8')).toBe('unstaged replacement\n');
    expect(fixture.starts).toBe(0);
  } finally {
    await h.close();
  }
});

it('reports an unknown sample for an unmerged both-deleted path', async () => {
  const now = 1_000_000;
  const { h } = await executionFixture(undefined, null, { now: () => now });
  try {
    const { state, group } = await readyImplementation(h);
    const tree = worktreePath(state, group);
    const scope = { runId: state.run.id, group: group.slug, step: 'code' };

    unlinkSync(join(tree, 'lib.ts'));
    expect((await read(h, scope)).managed?.liveDiff).toEqual({
      readAt: now,
      counts: { ...clean, total: 1, unstaged: 1 },
    });

    const blob = git(tree, 'rev-parse', 'HEAD:lib.ts');
    git(tree, 'update-index', '--force-remove', '--', 'lib.ts');
    // Stage 1 only: the merge base had this file, and both sides deleted it.
    execFileSync('git', ['update-index', '--index-info'], {
      cwd: tree,
      input: `100644 ${blob} 1\tlib.ts\n`,
    });
    expect(git(tree, 'status', '--porcelain=v1')).toBe('DD lib.ts');
    expect((await read(h, scope)).managed?.liveDiff).toEqual({ readAt: now, counts: null });
  } finally {
    await h.close();
  }
});

it('reports an unknown sample if the linked checkout is missing or points at another group', async () => {
  const { h } = await executionFixture(undefined, null, { now: () => 1_000_000 });
  try {
    const { state, group } = await readyImplementation(h, 2);
    const tree = worktreePath(state, group);
    const marker = join(tree, '.git');
    const original = readFileSync(marker);
    const other = worktreePath(state, state.groups[1]!);
    const scope = { runId: state.run.id, group: group.slug, step: 'code' };
    try {
      writeFileSync(marker, readFileSync(join(other, '.git')));
      expect((await read(h, scope)).managed?.liveDiff).toEqual({ readAt: 1_000_000, counts: null });
      unlinkSync(marker); // Git discovery must not fall back to the parent repository.
      expect((await read(h, scope)).managed?.liveDiff).toEqual({ readAt: 1_000_000, counts: null });
    } finally {
      writeFileSync(marker, original);
    }
  } finally {
    await h.close();
  }
});

it('checks run.read before invoking the live status read', async () => {
  const { h } = await executionFixture(undefined, null, { now: () => 1_000_000 });
  try {
    // Start the local fixture before enabling server mode, which requires an origin.
    // Access policy is first evaluated below, when making an authenticated request.
    const { state, group } = await readyImplementation(h);
    const settings = join(String(h.environment.XDG_CONFIG_HOME), 'aip');
    mkdirSync(settings, { recursive: true });
    writeFileSync(
      join(settings, 'settings.yaml'),
      'server: { enabled: true, public_url: "https://aip.example.com", default_role: viewer }\n',
    );
    writeFileSync(
      join(settings, 'access.yaml'),
      'rules:\n  - id: no-worktree-reader\n    effect: deny\n    actions: [run.read]\n    subject: { groups: [restricted] }\n',
    );
    const email = 'worktree-reader@example.test';
    const { url } = (await h.call('login_link_create', { email })) as { url: string };
    const { user } = (await h.call('auth_link_login', { code: url.split('/auth/link/')[1]! })) as {
      user: { id: string };
    };
    await h.call('users_set', { email, attributes: { role: ['viewer'] } });
    const params = { runId: state.run.id, group: group.slug, step: 'code' };
    const readAsUser = () => request(h.socket, 'run_observations', params, 30_000, user.id);
    await expect(readAsUser()).resolves.toMatchObject({ managed: { liveDiff: { counts: clean } } });
    await h.call('users_set', { email, attributes: { role: ['viewer'], groups: ['restricted'] } });
    const calls: GitCall[] = [];
    observeGit((call) => calls.push(call));
    await expect(readAsUser()).rejects.toMatchObject({ remoteCode: 'access.denied' });
    expect(calls.some(({ args }) => args.includes('--porcelain=v1'))).toBe(false);
  } finally {
    observeGit(null);
    await h.close();
  }
});
