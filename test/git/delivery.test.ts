import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import * as runner from '../../src/platform/git/runner.ts';
import * as recovery from '../../src/platform/git/target/recovery.ts';

import {
  CONFLICT_REASON,
  RUN_WORKTREE,
  commitAll,
  commitResolve,
  diffStat,
  fileDiff,
  rangePatch,
  filesWithMarkers,
  prepareResolve,
  deliver,
  deliverToTarget,
  ensureWorktree,
  mergeBranch,
  observeGit,
  prepareRunBranch,
  runWorktreeRoot,
  type DeliveryRequest,
  type GroupChange,
} from '../../src/platform/git/index.ts';

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/** The ref update that publishes a commit delivery: HEAD, or the checked-out branch it names. */
function published(ref: string | undefined): boolean {
  return ref !== undefined && (ref === 'HEAD' || ref.startsWith('refs/heads/'));
}

/** The index exactly as Git stores it: mode, object and stage of every path. */
function indexState(repo: string): string {
  return sh(repo, 'ls-files', '--stage');
}

/**
 * Makes the first Git call of `repo` that `match` accepts fail instead of running, the way a
 * killed daemon interrupts a delivery at that step. With `after`, the call completes first.
 */
function interrupt(
  repo: string,
  match: (args: string[]) => boolean,
  after = false,
  message = 'interrupted delivery',
): () => void {
  return watch(repo, match, async (repository, args, options) => {
    if (after) await runner.runGit(repository, args, options);
    throw new Error(message);
  });
}

/** Runs `action` once before the first matching Git call of `repo`, then lets every call through. */
function watch(
  repo: string,
  match: (args: string[]) => boolean,
  action: (
    repository: string,
    args: string[],
    options: Parameters<typeof runner.runGit>[2],
  ) => Promise<void>,
): () => void {
  const original = runner.runGit;
  let done = false;
  const spy = vi.spyOn(runner, 'runGit').mockImplementation(async (repository, args, options) => {
    if (repository === repo && !done && match(args)) {
      done = true;
      await action(repository, args, options);
    }
    return original(repository, args, options);
  });
  return () => spy.mockRestore();
}

const RUN = 'refs/aip/run000000003/run';

async function setup(
  edit: (tree: string) => void,
  include: string[] = [],
  beforeSnapshot?: (repo: string) => void,
): Promise<{ repo: string; change: GroupChange }> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'aip-deliver-test-')));
  const repo = join(base, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  sh(repo, 'config', 'user.name', 'Test');
  sh(repo, 'config', 'user.email', 'test@example.com');
  writeFileSync(join(repo, 'app.ts'), 'one\ntwo\nthree\n');
  writeFileSync(join(repo, 'other.ts'), 'other\n');
  writeFileSync(join(repo, 'old.ts'), 'old\n');
  writeFileSync(join(repo, 'logo.bin'), Buffer.from([0, 1, 2]));
  writeFileSync(join(repo, '.gitignore'), 'plans/\n');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'base');
  mkdirSync(join(repo, 'plans'));
  writeFileSync(join(repo, 'plans', 'plan.md'), 'plan\n');
  beforeSnapshot?.(repo);
  await prepareRunBranch(repo, RUN, { workingTree: true, include, snapshotRef: null });
  const root = runWorktreeRoot(join(base, 'work'), 'run000000003');
  const runTree = await ensureWorktree(repo, join(root, RUN_WORKTREE), RUN, null);
  const groupRef = 'refs/aip/run000000003/groups/a';
  const tree = await ensureWorktree(repo, join(root, 'a'), groupRef, RUN);
  edit(tree);
  await commitAll(tree, 'aip(a/code): change', groupRef, include);
  const merged = await mergeBranch(runTree, groupRef, 'aip: merge a', RUN);
  if (merged.kind !== 'merged' || !merged.commit) throw new Error('merge failed');
  return { repo, change: { group: 'a', from: `${merged.commit}^1`, to: merged.commit } };
}

type GroupEdit = [group: string, edit: (tree: string) => void];

/**
 * A run with groups merged one after the other: `a` edits app.ts, `b` app.ts and more, then the
 * `extra` groups.
 */
async function setupGroups(
  extra: GroupEdit[] = [],
): Promise<{ repo: string; changes: GroupChange[] }> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'aip-deliver-test-')));
  const repo = join(base, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  sh(repo, 'config', 'user.name', 'Test');
  sh(repo, 'config', 'user.email', 'test@example.com');
  writeFileSync(join(repo, 'app.ts'), 'one\ntwo\nthree\n');
  writeFileSync(join(repo, 'other.ts'), 'other\n');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'base');
  await prepareRunBranch(repo, RUN, { workingTree: true, include: [], snapshotRef: null });
  const root = runWorktreeRoot(join(base, 'work'), 'run000000003');
  const runTree = await ensureWorktree(repo, join(root, RUN_WORKTREE), RUN, null);
  const edits: GroupEdit[] = [
    ['a', editApp],
    [
      'b',
      (tree) => {
        writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\nfour\n');
        writeFileSync(join(tree, 'other.ts'), 'other b\n');
        writeFileSync(join(tree, 'added.ts'), 'added by b\n');
      },
    ],
    ...extra,
  ];
  const changes: GroupChange[] = [];
  for (const [group, edit] of edits) {
    const groupRef = `refs/aip/run000000003/groups/${group}`;
    const tree = await ensureWorktree(repo, join(root, group), groupRef, RUN);
    edit(tree);
    await commitAll(tree, `aip(${group}/code): change`, groupRef, []);
    const merged = await mergeBranch(runTree, groupRef, `aip: merge ${group}`, RUN);
    if (merged.kind !== 'merged' || !merged.commit) throw new Error('merge failed');
    changes.push({ group, from: `${merged.commit}^1`, to: merged.commit });
  }
  return { repo, changes };
}

function request(
  repo: string,
  change: GroupChange,
  overrides: Partial<DeliveryRequest> = {},
): DeliveryRequest {
  return {
    repository: repo,
    changes: [change],
    mode: 'worktree',
    force: false,
    message: 'feat: from aip',
    branch: 'aip/run000000003',
    runRef: RUN,
    ...overrides,
  };
}

/**
 * A commit on top of `parent` that adds one file, built in a temporary index: the index and the
 * files of the user are never touched, so it can feed a delivery after another one moved HEAD.
 */
function commitFile(repo: string, parent: string, file: string, content: string): string {
  const index = join(mkdtempSync(join(tmpdir(), 'aip-index-test-')), 'index');
  const env = { ...process.env, GIT_INDEX_FILE: index };
  execFileSync('git', ['read-tree', parent], { cwd: repo, env });
  const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: repo,
    input: content,
    encoding: 'utf8',
  }).trim();
  execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${oid},${file}`], {
    cwd: repo,
    env,
  });
  const tree = execFileSync('git', ['write-tree'], { cwd: repo, env, encoding: 'utf8' }).trim();
  return execFileSync('git', ['commit-tree', tree, '-p', parent, '-m', `add ${file}`], {
    cwd: repo,
    encoding: 'utf8',
  }).trim();
}

const editApp = (tree: string) => writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\n');

describe('delivery to a target branch', () => {
  it.each([false, true])(
    'cleans a delivery first recorded between marker reads (live owner: %s)',
    async (live) => {
      const { repo, change } = await setup(editApp);
      const base = sh(repo, 'rev-parse', 'HEAD');
      const req = {
        ...request(repo, change),
        base,
        sourceCommit: base,
        sourceBranch: 'main',
        target: { name: 'main', strategy: 'existing' as const },
      };
      const path = join(repo, '.git', 'aip-target-delivery.json');
      let resume!: () => void;
      let reached!: () => void;
      const paused = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const release = new Promise<void>((resolve) => {
        resume = resolve;
      });
      const originalRecovery = recovery.recoverCheckout;
      const recoverySpy = vi
        .spyOn(recovery, 'recoverCheckout')
        .mockImplementationOnce(async (...args) => {
          const result = await originalRecovery(...args);
          expect(existsSync(path)).toBe(false);
          reached();
          await release;
          return result;
        });
      const first = deliverToTarget(req);
      let finish!: () => void;
      let committed!: () => void;
      const atCleanup = new Promise<void>((resolve) => {
        committed = resolve;
      });
      const finishCleanup = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const originalRecord = recovery.recordCheckout;
      const recordSpy = vi.spyOn(recovery, 'recordCheckout').mockImplementation(async (...args) => {
        const record = await originalRecord(...args);
        return {
          clear: async () => {
            committed();
            await finishCleanup;
            if (!live) throw new Error('interrupted before journal cleanup');
            await record.clear();
          },
          recordInstalled: () => record.recordInstalled(),
        };
      });
      let second: Promise<unknown> | undefined;
      try {
        await paused;
        second = deliverToTarget(req).catch((error: unknown) => error);
        await atCleanup;
        if (!live) {
          finish();
          expect(await second).toEqual(new Error('interrupted before journal cleanup'));
        }
        const commit = sh(repo, 'rev-parse', 'HEAD');
        const marker = sh(
          repo,
          'for-each-ref',
          '--format=%(refname)',
          `${RUN.slice(0, -3)}deliveries/`,
        );
        const journal = readFileSync(path, 'utf8');
        writeFileSync(join(repo, 'other.ts'), 'local edit after delivery\n');
        const index = sh(repo, 'write-tree');
        const refs = sh(repo, 'show-ref');
        resume();
        const result = await first;
        expect(result).toMatchObject(
          live
            ? { kind: 'refused', reason: expect.stringContaining('still in progress') }
            : { kind: 'applied', commit },
        );
        expect(sh(repo, 'show-ref')).toBe(refs);
        expect(sh(repo, 'write-tree')).toBe(index);
        expect(readFileSync(join(repo, 'other.ts'), 'utf8')).toBe('local edit after delivery\n');
        expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
        if (live) {
          expect(readFileSync(path, 'utf8')).toBe(journal);
          finish();
          expect(await second).toMatchObject({ kind: 'applied', commit });
        }
        expect(existsSync(path)).toBe(false);
        recordSpy.mockRestore();
        sh(repo, 'update-ref', '-d', marker);
        expect(await deliverToTarget({ ...req, runRef: 'refs/aip/next/run' })).toMatchObject({
          kind: 'applied',
        });
        expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(commit);
        expect(sh(repo, 'diff', '--cached')).toBe('');
        expect(readFileSync(join(repo, 'other.ts'), 'utf8')).toBe('local edit after delivery\n');
        expect(existsSync(path)).toBe(false);
      } finally {
        resume();
        finish();
        await first;
        await second;
        recoverySpy.mockRestore();
        recordSpy.mockRestore();
      }
    },
  );

  it('keeps journal ownership after ref commit until cleanup has finished', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    const req = {
      ...request(repo, change),
      base,
      sourceCommit: base,
      sourceBranch: 'main',
      target: { name: 'main', strategy: 'existing' as const },
    };
    const next = { ...req, runRef: 'refs/aip/next/run' };
    const path = join(repo, '.git', 'aip-target-delivery.json');
    let resume!: () => void;
    let reached!: () => void;
    const paused = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const release = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const original = recovery.recordCheckout;
    const spy = vi.spyOn(recovery, 'recordCheckout').mockImplementation(async (...args) => {
      const record = await original(...args);
      return {
        clear: async () => {
          reached();
          await release;
          await record.clear();
        },
        recordInstalled: () => record.recordInstalled(),
      };
    });
    const first = deliverToTarget(req);
    try {
      await paused;
      expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(base);
      const refs = sh(repo, 'show-ref');
      const index = sh(repo, 'write-tree');
      const journal = readFileSync(path, 'utf8');
      for (const pending of [next, req]) {
        expect(await deliverToTarget(pending)).toMatchObject({
          kind: 'refused',
          reason: expect.stringContaining('still in progress'),
        });
      }
      expect(readFileSync(path, 'utf8')).toBe(journal);
      expect(sh(repo, 'show-ref')).toBe(refs);
      expect(sh(repo, 'write-tree')).toBe(index);
      expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toContain('TWO');
    } finally {
      resume();
      await first;
      spy.mockRestore();
    }
    expect(await first).toMatchObject({ kind: 'applied' });
    expect(existsSync(path)).toBe(false);
    // A later delivery with a real change is interrupted after its checkout: the working files
    // hold the delivery, the index does not, and the journal proves the checkout ran.
    const from = sh(repo, 'rev-parse', 'HEAD');
    const to = commitFile(repo, from, 'app.ts', 'one\nTWO\nthree\nfive\n');
    const later = { ...req, runRef: 'refs/aip/next/run', changes: [{ group: 'b', from, to }] };
    const originalGit = runner.runGit;
    const interrupted = vi
      .spyOn(runner, 'runGit')
      .mockImplementation(async (repository, args, options) => {
        const result = await originalGit(repository, args, options);
        if (repository === repo && args[0] === 'read-tree' && args[1] === '-m')
          throw new Error('next delivery interrupted after checkout');
        return result;
      });
    try {
      await expect(deliverToTarget(later)).rejects.toThrow('next delivery interrupted');
    } finally {
      interrupted.mockRestore();
    }
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\nfive\n');
    // The temporary index of the record proves the checkout ran: the retry finishes the delivery.
    expect(await deliverToTarget(later)).toMatchObject({ kind: 'applied' });
    expect(existsSync(path)).toBe(false);
    expect(sh(repo, 'diff', '--cached')).toBe('');
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(from);
  });

  it('reads an already delivered result even if another worktree now owns the target', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    const req = {
      ...request(repo, change),
      base,
      sourceCommit: base,
      sourceBranch: 'main',
      target: { name: 'main', strategy: 'existing' as const },
    };
    const applied = await deliverToTarget(req);
    const other = join(repo, '..', 'occupied');
    sh(repo, 'worktree', 'add', '--force', other, 'main');
    const journalPath = join(repo, '.git', 'aip-target-delivery.json');
    const journal = JSON.stringify({
      ref: 'refs/heads/main',
      marker: sh(repo, 'for-each-ref', '--format=%(refname)', `${RUN.slice(0, -3)}deliveries/`),
      tip: base,
      commit: sh(repo, 'rev-parse', 'HEAD'),
    });
    writeFileSync(journalPath, journal);
    writeFileSync(join(other, 'other.ts'), 'staged elsewhere\n');
    sh(other, 'add', 'other.ts');
    const refs = sh(repo, 'show-ref');
    const index = sh(repo, 'write-tree');
    const otherIndex = sh(other, 'write-tree');
    expect(await deliverToTarget(req)).toEqual(applied);
    expect(sh(repo, 'show-ref')).toBe(refs);
    expect(sh(repo, 'write-tree')).toBe(index);
    expect(sh(other, 'write-tree')).toBe(otherIndex);
    expect(readFileSync(join(other, 'other.ts'), 'utf8')).toBe('staged elsewhere\n');
    expect(existsSync(journalPath)).toBe(false);
  });

  it.each([false, true])(
    'does not recover a live delivery paused before checkout (interrupted: %s)',
    async (interrupt) => {
      const { repo, change } = await setup(editApp);
      const base = sh(repo, 'rev-parse', 'HEAD');
      const req = {
        ...request(repo, change),
        base,
        sourceCommit: base,
        sourceBranch: 'main',
        target: { name: 'main', strategy: 'existing' as const },
      };
      const journalPath = join(repo, '.git', 'aip-target-delivery.json');
      let resume!: () => void;
      let reached!: () => void;
      const paused = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const release = new Promise<void>((resolve) => {
        resume = resolve;
      });
      const original = runner.runGit;
      const spy = vi
        .spyOn(runner, 'runGit')
        .mockImplementation(async (repository, args, options) => {
          if (repository === repo && args[0] === 'read-tree' && args[1] === '-m') {
            reached();
            await release;
            const result = await original(repository, args, options);
            if (interrupt) throw new Error('interrupted after checkout');
            return result;
          }
          return original(repository, args, options);
        });
      const first = deliverToTarget(req);
      // Attach the rejection handler before allowing the simulated interruption.
      const outcome = first.then(
        (value) => value,
        (error: unknown) => error,
      );
      try {
        await paused;
        const journal = readFileSync(journalPath, 'utf8');
        const refs = sh(repo, 'show-ref');
        const index = sh(repo, 'write-tree');
        expect(await deliverToTarget(req)).toMatchObject({
          kind: 'refused',
          reason: expect.stringContaining('still in progress'),
        });
        expect(readFileSync(journalPath, 'utf8')).toBe(journal);
        expect(sh(repo, 'show-ref')).toBe(refs);
        expect(sh(repo, 'write-tree')).toBe(index);
        expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\ntwo\nthree\n');
      } finally {
        resume();
        await outcome;
        spy.mockRestore();
      }
      if (interrupt) {
        expect(existsSync(journalPath)).toBe(true);
        const journal = readFileSync(journalPath, 'utf8');
        const refs = sh(repo, 'show-ref');
        const index = sh(repo, 'write-tree');
        expect(await deliverToTarget({ ...req, runRef: 'refs/aip/another/run' })).toMatchObject({
          kind: 'refused',
          reason: expect.stringContaining('retry that exact delivery'),
        });
        expect(readFileSync(journalPath, 'utf8')).toBe(journal);
        expect(sh(repo, 'show-ref')).toBe(refs);
        expect(sh(repo, 'write-tree')).toBe(index);
        expect(await deliverToTarget(req)).toMatchObject({ kind: 'applied' });
      } else expect(await outcome).toMatchObject({ kind: 'applied' });
      expect(existsSync(journalPath)).toBe(false);
      expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(base);
      expect(sh(repo, 'diff', '--cached')).toBe('');
      expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toContain('TWO');
    },
  );

  it.each(['clean', 'unstaged', 'staged', 'conflict', 'deleted', 'untracked'])(
    'delivers to the current branch safely with %s files and retries without duplicate commits',
    async (state) => {
      const { repo, change } = await setup(editApp);
      const base = sh(repo, 'rev-parse', 'HEAD');
      const req = {
        ...request(repo, change),
        base,
        sourceCommit: base,
        sourceBranch: 'main',
        target: { name: 'main', strategy: 'existing' as const },
      };
      if (state === 'unstaged' || state === 'staged')
        writeFileSync(join(repo, 'other.ts'), 'private edit\n');
      if (state === 'staged') sh(repo, 'add', 'other.ts');
      if (state === 'conflict') writeFileSync(join(repo, 'app.ts'), 'private conflict\n');
      if (state === 'deleted') rmSync(join(repo, 'app.ts'));
      if (state === 'untracked') writeFileSync(join(repo, 'notes.txt'), 'private untracked\n');
      const staged = state === 'staged' ? sh(repo, 'rev-parse', ':other.ts') : '';
      const before = sh(repo, 'status', '--porcelain');
      const indexBefore = sh(repo, 'write-tree');
      if (state === 'conflict' || state === 'deleted') {
        const result = await deliverToTarget(req);
        expect(result).toMatchObject({ kind: 'refused' });
        expect(sh(repo, 'rev-parse', 'HEAD')).toBe(base);
        expect(sh(repo, 'status', '--porcelain')).toBe(before);
        expect(sh(repo, 'write-tree')).toBe(indexBefore);
        expect(sh(repo, 'for-each-ref', `${RUN.slice(0, -3)}deliveries/`)).toBe('');
        expect(result).toMatchObject({ files: ['app.ts'], conflict: true });
        if (state === 'deleted') expect(existsSync(join(repo, 'app.ts'))).toBe(false);
        else expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('private conflict\n');
        writeFileSync(join(repo, 'app.ts'), 'one\ntwo\nthree\n');
      }
      const applied = await deliverToTarget(req);
      expect(applied).toMatchObject({ kind: 'applied', commit: expect.any(String) });
      expect(await deliverToTarget(req)).toEqual(applied);
      expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(base);
      expect(sh(repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('app.ts');
      expect(sh(repo, 'diff', '--cached', '--name-only')).toBe(
        state === 'staged' ? 'other.ts' : '',
      );
      expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toContain('TWO');
      if (state === 'staged') expect(sh(repo, 'rev-parse', ':other.ts')).toBe(staged);
      if (state === 'unstaged' || state === 'staged') {
        expect(readFileSync(join(repo, 'other.ts'), 'utf8')).toBe('private edit\n');
        expect(sh(repo, 'show', 'HEAD:other.ts')).toBe('other');
      }
      if (state === 'untracked')
        expect(readFileSync(join(repo, 'notes.txt'), 'utf8')).toBe('private untracked\n');
    },
  );

  it.each(['duplicate', 'unavailable'])(
    'refuses a %s checkout without changing either tree',
    async (state) => {
      const { repo, change } = await setup(editApp);
      const base = sh(repo, 'rev-parse', 'HEAD');
      const other = join(repo, '..', 'occupied');
      sh(repo, 'worktree', 'add', '--force', other, 'main');
      if (state === 'unavailable') {
        sh(repo, 'worktree', 'lock', other);
        rmSync(other, { recursive: true });
      }
      const refs = sh(repo, 'show-ref');
      const index = sh(repo, 'write-tree');
      const result = await deliverToTarget({
        ...request(repo, change),
        base,
        sourceCommit: base,
        sourceBranch: 'main',
        target: { name: 'main', strategy: 'existing' },
      });
      expect(result).toMatchObject({ kind: 'refused', reason: expect.stringContaining(other) });
      expect(sh(repo, 'show-ref')).toBe(refs);
      expect(sh(repo, 'write-tree')).toBe(index);
      expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\ntwo\nthree\n');
      if (state === 'duplicate') {
        expect(sh(other, 'write-tree')).toBe(index);
        expect(sh(other, 'status', '--porcelain')).toBe('');
        expect(readFileSync(join(other, 'app.ts'), 'utf8')).toBe('one\ntwo\nthree\n');
      }
    },
  );

  it('does not create missing existing targets or overwrite existing create targets', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    for (const target of [
      { name: 'missing', strategy: 'existing' as const },
      { name: 'main', strategy: 'create' as const },
    ]) {
      expect(
        await deliverToTarget({
          ...request(repo, change),
          base,
          sourceCommit: base,
          sourceBranch: 'main',
          target,
        }),
      ).toMatchObject({ kind: 'refused' });
    }
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(base);
    expect(sh(repo, 'branch', '--list', 'missing')).toBe('');
  });

  it('creates from the source tip without touching the working copy or its staged changes', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'other.ts'), 'source advance\n');
    sh(repo, 'commit', '-qam', 'advance');
    const tip = sh(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'notes.md'), 'staged\n');
    sh(repo, 'add', 'notes.md');
    const before = sh(repo, 'status', '--porcelain');
    const result = await deliverToTarget({
      ...request(repo, change),
      base,
      sourceCommit: base,
      sourceBranch: 'main',
      target: { name: 'feature/test', strategy: 'create' },
    });
    expect(result).toMatchObject({ kind: 'applied', commit: expect.any(String) });
    expect(sh(repo, 'rev-parse', 'feature/test^')).toBe(tip);
    expect(sh(repo, 'show', 'feature/test:app.ts')).toContain('TWO');
    expect(sh(repo, 'status', '--porcelain')).toBe(before);
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(tip);
  });

  it('advances an existing free branch with one commit and leaves HEAD untouched', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    sh(repo, 'branch', 'target');
    const calls: string[][] = [];
    observeGit(({ args }) => calls.push(args));
    let result;
    try {
      result = await deliverToTarget({
        ...request(repo, change),
        base,
        sourceCommit: base,
        sourceBranch: 'main',
        target: { name: 'target', strategy: 'existing' },
      });
    } finally {
      observeGit(null);
    }
    expect(calls.some((args) => args[0] === 'branch' && args.includes('-f'))).toBe(false);
    expect(result).toMatchObject({ kind: 'applied', commit: expect.any(String) });
    expect(sh(repo, 'rev-parse', 'target^')).toBe(base);
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(base);
    expect(sh(repo, 'show', 'target:app.ts')).toContain('TWO');
    expect(sh(repo, 'status', '--porcelain')).toBe('');
  });

  it('refuses a target whose history does not contain the source commit', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    const unrelated = sh(repo, 'commit-tree', `${base}^{tree}`, '-m', 'unrelated');
    sh(repo, 'update-ref', 'refs/heads/target', unrelated);
    const result = await deliverToTarget({
      ...request(repo, change),
      base,
      sourceCommit: base,
      sourceBranch: 'main',
      target: { name: 'target', strategy: 'existing' },
    });
    expect(result).toMatchObject({ kind: 'refused', reason: expect.stringContaining('descend') });
    expect(sh(repo, 'rev-parse', 'target')).toBe(unrelated);
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(base);
  });

  it('refuses conflicts even with force and rejects an occupied worktree', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    sh(repo, 'branch', 'target');
    const tree = join(repo, '..', 'target');
    sh(repo, 'worktree', 'add', '-q', tree, 'target');
    const req = {
      ...request(repo, change),
      base,
      sourceCommit: base,
      sourceBranch: 'main',
      target: { name: 'target', strategy: 'existing' as const },
      force: true,
    };
    expect(await deliverToTarget(req)).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('checked out'),
    });
    writeFileSync(join(tree, 'app.ts'), 'one\nconflict\nthree\n');
    sh(tree, 'commit', '-qam', 'conflict');
    sh(repo, 'worktree', 'remove', tree);
    const tip = sh(repo, 'rev-parse', 'target');
    expect(await deliverToTarget(req)).toMatchObject({
      kind: 'refused',
      files: ['app.ts'],
      conflict: true,
    });
    expect(sh(repo, 'rev-parse', 'target')).toBe(tip);
  });

  it('refuses a concurrent branch update instead of overwriting it', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    sh(repo, 'branch', 'target');
    const other = sh(repo, 'commit-tree', `${base}^{tree}`, '-p', base, '-m', 'concurrent');
    observeGit(({ args }) => {
      if (args[0] === 'update-ref' && args[1] === '--stdin') {
        observeGit(null);
        sh(repo, 'update-ref', 'refs/heads/target', other, base);
      }
    });
    try {
      const result = await deliverToTarget({
        ...request(repo, change),
        base,
        sourceCommit: base,
        sourceBranch: 'main',
        target: { name: 'target', strategy: 'existing' },
      });
      expect(result).toMatchObject({ kind: 'refused', reason: expect.stringContaining('changed') });
      expect(sh(repo, 'rev-parse', 'target')).toBe(other);
    } finally {
      observeGit(null);
    }
  });

  it('refuses a current-branch change before locking without changing files or recording success', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    const other = sh(repo, 'commit-tree', `${base}^{tree}`, '-p', base, '-m', 'concurrent');
    observeGit(({ args }) => {
      if (args[0] === 'commit-tree') {
        observeGit(null);
        sh(repo, 'update-ref', 'refs/heads/main', other, base);
      }
    });
    const req = {
      ...request(repo, change),
      base,
      sourceCommit: base,
      sourceBranch: 'main',
      target: { name: 'main', strategy: 'existing' as const },
    };
    try {
      expect(await deliverToTarget(req)).toMatchObject({
        kind: 'refused',
        reason: expect.stringContaining('changed'),
      });
    } finally {
      observeGit(null);
    }
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(other);
    expect(sh(repo, 'status', '--porcelain')).toBe('');
    expect(
      sh(repo, 'for-each-ref', '--format=%(refname)', 'refs/aip/run000000003/deliveries'),
    ).toBe('');
    expect(await deliverToTarget(req)).toMatchObject({ kind: 'applied' });
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(other);
  });

  it('creates the branch even if there are no changes to apply', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    const result = await deliverToTarget({
      ...request(repo, change),
      changes: [],
      base,
      sourceCommit: base,
      sourceBranch: 'main',
      target: { name: 'empty', strategy: 'create' },
    });
    expect(result).toMatchObject({ kind: 'applied', commit: expect.any(String) });
    expect(sh(repo, 'rev-parse', 'empty^')).toBe(base);
  });

  it('recovers an interrupted delivery only for the same changes and a descendant branch', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    const req = {
      ...request(repo, change),
      base,
      sourceCommit: base,
      sourceBranch: 'main',
      target: { name: 'recovery', strategy: 'create' as const },
    };
    const first = await deliverToTarget(req);
    expect(first.kind).toBe('applied');
    expect(await deliverToTarget(req)).toEqual(first);
    const commit = sh(repo, 'rev-parse', 'recovery');
    const next = sh(repo, 'commit-tree', `${commit}^{tree}`, '-p', commit, '-m', 'later');
    sh(repo, 'update-ref', 'refs/heads/recovery', next, commit);
    expect(await deliverToTarget(req)).toEqual(first);
    expect(await deliverToTarget({ ...req, changes: [] })).toMatchObject({ kind: 'refused' });
    sh(repo, 'update-ref', 'refs/heads/recovery', base, next);
    expect(await deliverToTarget(req)).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('no longer contains'),
    });
  });

  it('uses the real source commit with an include snapshot and excludes include changes', async () => {
    const { repo, change } = await setup(
      (tree) => {
        editApp(tree);
        writeFileSync(join(tree, 'plans', 'plan.md'), 'agent plan\n');
      },
      ['plans/'],
    );
    const sourceCommit = sh(repo, 'rev-parse', 'HEAD');
    const base = sh(repo, 'rev-parse', change.from);
    expect(base).not.toBe(sourceCommit);
    const result = await deliverToTarget({
      ...request(repo, change),
      base,
      sourceCommit,
      sourceBranch: 'main',
      include: ['plans/'],
      target: { name: 'snapshot', strategy: 'create' },
    });
    expect(result).toMatchObject({ kind: 'applied', files: ['app.ts'] });
    expect(sh(repo, 'show', '--name-only', '--format=', 'snapshot')).toBe('app.ts');
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan\n');
  });

  it('does not deliver unrelated dirty files from a working-tree snapshot', async () => {
    const { repo, change } = await setup(editApp, [], (dir) => {
      writeFileSync(join(dir, 'other.ts'), 'private dirty change\n');
      writeFileSync(join(dir, 'private.txt'), 'private untracked\n');
    });
    const sourceCommit = sh(repo, 'rev-parse', 'HEAD');
    const base = sh(repo, 'rev-parse', change.from);
    expect(base).not.toBe(sourceCommit);
    const result = await deliverToTarget({
      ...request(repo, change),
      base,
      sourceCommit,
      sourceBranch: 'main',
      target: { name: 'snapshot-dirty', strategy: 'create' },
    });
    expect(result).toMatchObject({ kind: 'applied', files: ['app.ts'] });
    expect(sh(repo, 'show', '--name-only', '--format=', 'snapshot-dirty')).toBe('app.ts');
    expect(sh(repo, 'show', 'snapshot-dirty:other.ts')).toBe('other');
    expect(sh(repo, 'status', '--porcelain')).toContain('private.txt');
  });

  it('advances the checked-out target and keeps unrelated staged, unstaged and untracked work', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'other.ts'), 'staged other\n');
    sh(repo, 'add', 'other.ts');
    writeFileSync(join(repo, 'other.ts'), 'staged other\nunstaged tail\n');
    writeFileSync(join(repo, 'notes.md'), 'untracked\n');
    const staged = sh(repo, 'rev-parse', ':other.ts');
    const outcome = await deliverToTarget({
      ...request(repo, change),
      base,
      sourceCommit: base,
      sourceBranch: 'main',
      target: { name: 'main', strategy: 'existing' },
    });
    expect(outcome).toMatchObject({ kind: 'applied', files: ['app.ts'] });
    expect(sh(repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('app.ts');
    expect(sh(repo, 'rev-parse', ':other.ts')).toBe(staged);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('other.ts');
    expect(sh(repo, 'diff', '--name-only')).toBe('other.ts');
    expect(readFileSync(join(repo, 'other.ts'), 'utf8')).toBe('staged other\nunstaged tail\n');
    expect(readFileSync(join(repo, 'notes.md'), 'utf8')).toBe('untracked\n');
    expect(sh(repo, 'rev-parse', ':app.ts')).toBe(sh(repo, 'rev-parse', 'HEAD:app.ts'));
  });

  it('advances the checked-out target with a compensating staged entry', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'other.ts'), 'staged other\n');
    sh(repo, 'add', 'other.ts');
    writeFileSync(join(repo, 'other.ts'), 'other\n');
    const staged = sh(repo, 'rev-parse', ':other.ts');
    const outcome = await deliverToTarget({
      ...request(repo, change),
      base,
      sourceCommit: base,
      sourceBranch: 'main',
      target: { name: 'main', strategy: 'existing' },
    });
    expect(outcome).toMatchObject({ kind: 'applied' });
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('other.ts');
    expect(sh(repo, 'rev-parse', ':other.ts')).toBe(staged);
    expect(readFileSync(join(repo, 'other.ts'), 'utf8')).toBe('other\n');
  });

  it.each(['staged', 'unstaged'])(
    'refuses a checked-out target when a run file has %s changes and repeats the refusal',
    async (state) => {
      const { repo, change } = await setup(editApp);
      const base = sh(repo, 'rev-parse', 'HEAD');
      writeFileSync(join(repo, 'app.ts'), 'one\nmine\nthree\n');
      if (state === 'staged') sh(repo, 'add', 'app.ts');
      const index = sh(repo, 'write-tree');
      const req = {
        ...request(repo, change),
        base,
        sourceCommit: base,
        sourceBranch: 'main',
        target: { name: 'main', strategy: 'existing' as const },
      };
      const first = await deliverToTarget(req);
      expect(first).toMatchObject({ kind: 'refused', files: ['app.ts'], conflict: true });
      expect(await deliverToTarget(req)).toEqual(first);
      expect(sh(repo, 'rev-parse', 'HEAD')).toBe(base);
      expect(sh(repo, 'write-tree')).toBe(index);
      expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nmine\nthree\n');
    },
  );
});

describe('delivery into the working tree', () => {
  it('leaves the changes uncommitted, without new commits, branches or staged files', async () => {
    const { repo, change } = await setup(editApp);
    const head = sh(repo, 'rev-parse', 'HEAD');
    expect(await deliver(request(repo, change))).toEqual({
      kind: 'applied',
      files: ['app.ts'],
      conflicts: [],
      commit: null,
      userEdits: [],
    });
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('M app.ts');
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('');
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(repo, 'branch', '--list', 'aip/*')).toBe('');
  });

  it('applies on top of new commits in the user branch', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'other.ts'), 'other changed\n');
    sh(repo, 'commit', '-q', '-am', 'user work');
    expect((await deliver(request(repo, change))).kind).toBe('applied');
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toContain('TWO');
    expect(readFileSync(join(repo, 'other.ts'), 'utf8')).toBe('other changed\n');
  });

  it('merges with uncommitted edits of the user in another place of the same file', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'app.ts'), 'one\ntwo\nthree\nmine\n');
    expect(await deliver(request(repo, change))).toMatchObject({
      kind: 'applied',
      files: ['app.ts'],
      conflicts: [],
    });
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\nmine\n');
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('');
  });

  it('refuses when uncommitted edits of the user conflict and changes nothing', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'app.ts'), 'one\nmine\nthree\n');
    expect(await deliver(request(repo, change))).toEqual({
      kind: 'refused',
      reason: CONFLICT_REASON,
      files: ['app.ts'],
      conflict: true,
    });
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nmine\nthree\n');
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('');
  });

  it('refuses a conflict with a commit of the user and changes nothing', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'app.ts'), 'one\ncommitted\nthree\n');
    sh(repo, 'commit', '-q', '-am', 'conflicting');
    expect(await deliver(request(repo, change))).toEqual({
      kind: 'refused',
      reason: CONFLICT_REASON,
      files: ['app.ts'],
      conflict: true,
    });
    expect(sh(repo, 'status', '--porcelain')).toBe('');
  });

  it('applies with conflict markers when forced', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'app.ts'), 'one\ncommitted\nthree\n');
    sh(repo, 'commit', '-q', '-am', 'conflicting');
    const outcome = await deliver(request(repo, change, { force: true }));
    expect(outcome).toMatchObject({ kind: 'applied', conflicts: ['app.ts'] });
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toContain('<<<<<<<');
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('');
  });

  it('handles renames, deletions, new and binary files', async () => {
    const { repo, change } = await setup((tree) => {
      execFileSync('git', ['mv', 'old.ts', 'renamed.ts'], { cwd: tree });
      writeFileSync(join(tree, 'logo.bin'), Buffer.from([0, 9, 9]));
      writeFileSync(join(tree, 'new.ts'), 'new\n');
      execFileSync('git', ['rm', '-q', 'other.ts'], { cwd: tree });
    });
    const outcome = await deliver(request(repo, change));
    expect(outcome).toMatchObject({
      kind: 'applied',
      files: ['logo.bin', 'new.ts', 'old.ts', 'other.ts', 'renamed.ts'],
    });
    expect(existsSync(join(repo, 'old.ts'))).toBe(false);
    expect(existsSync(join(repo, 'other.ts'))).toBe(false);
    expect(readFileSync(join(repo, 'renamed.ts'), 'utf8')).toBe('old\n');
    expect([...readFileSync(join(repo, 'logo.bin'))]).toEqual([0, 9, 9]);
  });
});

describe('commit and branch modes', () => {
  it('commits only the files of the run and keeps other uncommitted work', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'notes.md'), 'mine\n');
    const outcome = await deliver(request(repo, change, { mode: 'commit' }));
    expect(outcome).toMatchObject({ kind: 'applied', files: ['app.ts'] });
    expect(sh(repo, 'log', '-1', '--format=%s')).toBe('feat: from aip');
    expect(sh(repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('app.ts');
    expect(sh(repo, 'status', '--porcelain')).toBe('?? notes.md');
  });

  it('leaves ignored include paths uncommitted and keeps the rest of the working tree', async () => {
    const editBoth = (tree: string) => {
      writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\n');
      writeFileSync(join(tree, 'plans', 'plan.md'), 'plan 2\n');
      writeFileSync(join(tree, 'plans', 'tasks.md'), 'tasks\n');
    };
    const { repo, change } = await setup(editBoth, ['plans/']);
    writeFileSync(join(repo, 'other.ts'), 'private\n');
    const outcome = await deliver(request(repo, change, { mode: 'commit', include: ['plans/'] }));
    expect(outcome).toEqual({
      kind: 'applied',
      files: ['app.ts', 'plans/plan.md', 'plans/tasks.md'],
      conflicts: [],
      commit: expect.any(String),
      userEdits: [],
    });
    expect(sh(repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('app.ts');
    expect(sh(repo, 'show', 'HEAD:app.ts')).toBe('one\nTWO\nthree');
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan 2\n');
    expect(readFileSync(join(repo, 'plans', 'tasks.md'), 'utf8')).toBe('tasks\n');
    expect(readFileSync(join(repo, 'other.ts'), 'utf8')).toBe('private\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('M other.ts');
    // A retry keeps the include files, the user's edits and the single commit.
    const commit = sh(repo, 'rev-parse', 'HEAD');
    expect(
      await deliver(request(repo, change, { mode: 'commit', include: ['plans/'] })),
    ).toMatchObject({ kind: 'applied', commit });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(commit);
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan 2\n');
    expect(readFileSync(join(repo, 'plans', 'tasks.md'), 'utf8')).toBe('tasks\n');
    expect(readFileSync(join(repo, 'other.ts'), 'utf8')).toBe('private\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('M other.ts');
  });

  it('does not write include paths when the delivery is refused', async () => {
    const editBoth = (tree: string) => {
      writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\n');
      writeFileSync(join(tree, 'plans', 'plan.md'), 'plan 2\n');
    };
    const { repo, change } = await setup(editBoth, ['plans/']);
    const base = sh(repo, 'rev-parse', 'HEAD');
    const other = sh(repo, 'commit-tree', `${base}^{tree}`, '-p', base, '-m', 'concurrent');
    observeGit(({ args, cwd }) => {
      if (cwd !== repo || args[0] !== 'update-ref' || !published(args[1])) return;
      observeGit(null);
      sh(repo, 'update-ref', 'refs/heads/main', other, base);
    });
    try {
      expect(
        await deliver(request(repo, change, { mode: 'commit', include: ['plans/'] })),
      ).toMatchObject({ kind: 'refused', reason: expect.stringContaining('changed') });
    } finally {
      observeGit(null);
    }
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(other);
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('');
  });

  it('finishes the include paths of an interrupted delivery without a second commit', async () => {
    const editBoth = (tree: string) => {
      writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\n');
      writeFileSync(join(tree, 'plans', 'plan.md'), 'plan 2\n');
    };
    const { repo, change } = await setup(editBoth, ['plans/']);
    const journal = join(repo, '.git', 'aip-commit-delivery.json');
    const req = request(repo, change, { mode: 'commit', include: ['plans/'] });
    // A stop after the branch, the index and the files hold the delivery but before the include
    // paths are written: the journal stays published, the ignored file keeps its older content.
    const restore = interrupt(repo, (args) => args[1] === '--3way' && !args.includes('--cached'));
    try {
      await expect(deliver(req)).rejects.toThrow('interrupted delivery');
    } finally {
      restore();
    }
    const commit = sh(repo, 'rev-parse', 'HEAD');
    const index = indexState(repo);
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan\n');
    expect(JSON.parse(readFileSync(journal, 'utf8')).phase).toBe('published');
    // The retry of the same daemon finishes the include paths in the same commit.
    expect(await deliver(req)).toMatchObject({ kind: 'applied', commit });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(commit);
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan 2\n');
    expect(indexState(repo)).toBe(index);
    expect(sh(repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('app.ts');
    expect(sh(repo, 'log', '--format=%s', '-2').split('\n')).toHaveLength(2);
    expect(existsSync(journal)).toBe(false);
    // A repeated delivery of the same run leaves the include path alone and adds no commit.
    writeFileSync(join(repo, 'plans', 'plan.md'), 'plan 2\n');
    expect(await deliver(req)).toMatchObject({ kind: 'applied', commit });
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan 2\n');
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(commit);
  });

  it('delivers the include paths when HEAD already holds the run files', async () => {
    const editBoth = (tree: string) => {
      writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\n');
      writeFileSync(join(tree, 'plans', 'plan.md'), 'plan 2\n');
    };
    const { repo, change } = await setup(editBoth, ['plans/']);
    // The user already has the result of the run in HEAD while the ignored include path is old:
    // the delivered files matching HEAD must not skip the include paths of the delivery.
    writeFileSync(join(repo, 'app.ts'), 'one\nTWO\nthree\n');
    sh(repo, 'commit', '-q', '-am', 'user already has the run result');
    const head = sh(repo, 'rev-parse', 'HEAD');
    const req = request(repo, change, { mode: 'commit', include: ['plans/'] });
    expect(await deliver(req)).toMatchObject({ kind: 'applied', commit: head });
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan 2\n');
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(repo, 'log', '--format=%s', '-1')).toBe('user already has the run result');
    expect(existsSync(join(repo, '.git', 'aip-commit-delivery.json'))).toBe(false);
  });

  it('refuses a run file with unstaged changes and keeps its content', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'app.ts'), 'one\ntwo\nthree\nmine\n');
    writeFileSync(join(repo, 'notes.md'), 'mine\n');
    const head = sh(repo, 'rev-parse', 'HEAD');
    const index = sh(repo, 'write-tree');
    const outcome = await deliver(request(repo, change, { mode: 'commit' }));
    expect(outcome).toEqual({
      kind: 'refused',
      reason: expect.stringContaining('working tree'),
      files: ['app.ts'],
    });
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toEqual(outcome);
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(repo, 'write-tree')).toBe(index);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\ntwo\nthree\nmine\n');
    expect(readFileSync(join(repo, 'notes.md'), 'utf8')).toBe('mine\n');
  });

  it('keeps unrelated staged and unstaged work out of the commit and off the index', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'other.ts'), 'staged other\n');
    sh(repo, 'add', 'other.ts');
    writeFileSync(join(repo, 'other.ts'), 'staged other\nunstaged tail\n');
    writeFileSync(join(repo, 'notes.md'), 'untracked\n');
    const staged = sh(repo, 'rev-parse', ':other.ts');
    const outcome = await deliver(request(repo, change, { mode: 'commit' }));
    expect(outcome).toMatchObject({ kind: 'applied', files: ['app.ts'] });
    expect(sh(repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('app.ts');
    expect(sh(repo, 'show', 'HEAD:other.ts')).toBe('other');
    expect(sh(repo, 'rev-parse', ':other.ts')).toBe(staged);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('other.ts');
    expect(sh(repo, 'diff', '--name-only')).toBe('other.ts');
    expect(readFileSync(join(repo, 'other.ts'), 'utf8')).toBe('staged other\nunstaged tail\n');
    expect(readFileSync(join(repo, 'notes.md'), 'utf8')).toBe('untracked\n');
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan\n');
    expect(sh(repo, 'rev-parse', ':app.ts')).toBe(sh(repo, 'rev-parse', 'HEAD:app.ts'));
    expect(sh(repo, 'diff', '--cached', '--', 'app.ts')).toBe('');
  });

  it('keeps a compensating staged entry whose working file matches HEAD', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'other.ts'), 'staged other\n');
    sh(repo, 'add', 'other.ts');
    writeFileSync(join(repo, 'other.ts'), 'other\n');
    expect(sh(repo, 'diff', 'HEAD', '--name-only')).toBe('');
    const staged = sh(repo, 'rev-parse', ':other.ts');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'applied',
      files: ['app.ts'],
    });
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('other.ts');
    expect(sh(repo, 'rev-parse', ':other.ts')).toBe(staged);
    expect(readFileSync(join(repo, 'other.ts'), 'utf8')).toBe('other\n');
  });

  it('refuses when a run file has staged changes and names it without changes', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'app.ts'), 'one\nSTAGED\nthree\n');
    sh(repo, 'add', 'app.ts');
    const head = sh(repo, 'rev-parse', 'HEAD');
    const index = sh(repo, 'write-tree');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'refused',
      files: ['app.ts'],
    });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(repo, 'write-tree')).toBe(index);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nSTAGED\nthree\n');
  });

  it('refuses a staged run file even when the working copy equals HEAD', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'app.ts'), 'one\nSTAGED\nthree\n');
    sh(repo, 'add', 'app.ts');
    writeFileSync(join(repo, 'app.ts'), 'one\ntwo\nthree\n');
    expect(sh(repo, 'diff', 'HEAD', '--name-only')).toBe('');
    const index = sh(repo, 'write-tree');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'refused',
      files: ['app.ts'],
    });
    expect(sh(repo, 'write-tree')).toBe(index);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\ntwo\nthree\n');
  });

  it('repeats a refused staged delivery without changing anything', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'app.ts'), 'one\nSTAGED\nthree\n');
    sh(repo, 'add', 'app.ts');
    const head = sh(repo, 'rev-parse', 'HEAD');
    const index = sh(repo, 'write-tree');
    const first = await deliver(request(repo, change, { mode: 'commit' }));
    const second = await deliver(request(repo, change, { mode: 'commit' }));
    expect(second).toEqual(first);
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(repo, 'write-tree')).toBe(index);
  });

  it('does not make a second commit when a commit delivery is retried', async () => {
    const { repo, change } = await setup(editApp);
    expect((await deliver(request(repo, change, { mode: 'commit' }))).kind).toBe('applied');
    const commit = sh(repo, 'rev-parse', 'HEAD');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'applied',
      commit,
    });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(commit);
    expect(sh(repo, 'log', '--format=%s', '-2').split('\n')).toHaveLength(2);
  });

  it('restarts a delivery interrupted before the branch moved and keeps the user staging', async () => {
    const { repo, change } = await setup((tree) =>
      execFileSync('git', ['rm', '-q', 'other.ts'], { cwd: tree }),
    );
    writeFileSync(join(repo, 'private.txt'), 'private\n');
    sh(repo, 'add', 'private.txt');
    const staged = sh(repo, 'rev-parse', ':private.txt');
    const base = sh(repo, 'rev-parse', 'HEAD');
    const req = request(repo, change, { mode: 'commit' });
    // A stop between the two-tree checkout and the branch update: the index and the files already
    // hold the delivery while the branch, and so every reader, still holds the commit before it.
    const restore = interrupt(repo, (args) => args[0] === 'update-ref');
    try {
      await expect(deliver(req)).rejects.toThrow('interrupted delivery');
    } finally {
      restore();
    }
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(base);
    expect(existsSync(join(repo, 'other.ts'))).toBe(false);
    expect(
      JSON.parse(readFileSync(join(repo, '.git', 'aip-commit-delivery.json'), 'utf8')).phase,
    ).toBe('update');
    expect(await deliver(req)).toMatchObject({ kind: 'applied' });
    // The paths went back before the delivery ran again: one commit, no duplicate.
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(base);
    expect(sh(repo, 'log', '--format=%s', '-2').split('\n')).toHaveLength(2);
    expect(existsSync(join(repo, 'other.ts'))).toBe(false);
    expect(sh(repo, 'rev-parse', ':private.txt')).toBe(staged);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('private.txt');
    expect(readFileSync(join(repo, 'private.txt'), 'utf8')).toBe('private\n');
    expect(existsSync(join(repo, '.git', 'aip-commit-delivery.json'))).toBe(false);
  });

  it('restores the mode of a delivered executable bit when the update never reached the branch', async () => {
    const { repo, change } = await setup((tree) => chmodSync(join(tree, 'app.ts'), 0o755));
    const base = sh(repo, 'rev-parse', 'HEAD');
    const req = request(repo, change, { mode: 'commit' });
    // A stop between the two-tree checkout and the branch update: the file and its index entry
    // already carry the executable bit while HEAD still names the commit before the delivery.
    const restore = interrupt(repo, (args) => args[0] === 'update-ref');
    try {
      await expect(deliver(req)).rejects.toThrow('interrupted delivery');
    } finally {
      restore();
    }
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(base);
    expect(sh(repo, 'ls-files', '--stage', '--', 'app.ts')).toMatch(/^100755 /);
    // The retry brings the mode back together with the content and delivers again: no reverse
    // staged change of the mode stays behind.
    expect(await deliver(req)).toMatchObject({ kind: 'applied' });
    const blob = sh(repo, 'rev-parse', 'HEAD:app.ts');
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(base);
    expect(sh(repo, 'ls-files', '--stage', '--', 'app.ts')).toBe(`100755 ${blob} 0\tapp.ts`);
    expect(sh(repo, 'diff', 'HEAD', '--name-only')).toBe('');
    expect(sh(repo, 'diff', '--name-only')).toBe('');
    expect(sh(repo, 'log', '--format=%s', '-2').split('\n')).toHaveLength(2);
    expect(existsSync(join(repo, '.git', 'aip-commit-delivery.json'))).toBe(false);
  });

  it('keeps a file the user reverted and staged while the branch already moved', async () => {
    const { repo, change } = await setup(editApp);
    const req = request(repo, change, { mode: 'commit' });
    // A stop after the branch moved but before the journal reaches its published phase.
    const restore = interrupt(repo, (args) => args[0] === 'update-ref', true);
    try {
      await expect(deliver(req)).rejects.toThrow('interrupted delivery');
    } finally {
      restore();
    }
    const commit = sh(repo, 'rev-parse', 'HEAD');
    // The index and the file are the user's now: the delivery was already published, so the retry
    // must not check the delivered paths out again over that state.
    sh(repo, 'checkout', 'HEAD^', '--', 'app.ts');
    const index = indexState(repo);
    expect(await deliver(req)).toMatchObject({ kind: 'applied', commit });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(commit);
    expect(indexState(repo)).toBe(index);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('app.ts');
    expect(existsSync(join(repo, '.git', 'aip-commit-delivery.json'))).toBe(false);
  });

  it('keeps a delivered file the user reverted and staged after the checkout', async () => {
    const editBoth = (tree: string) => {
      writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\n');
      writeFileSync(join(tree, 'plans', 'plan.md'), 'plan 2\n');
    };
    const { repo, change } = await setup(editBoth, ['plans/']);
    const req = request(repo, change, { mode: 'commit', include: ['plans/'] });
    const restore = interrupt(repo, (args) => args[1] === '--3way' && !args.includes('--cached'));
    try {
      await expect(deliver(req)).rejects.toThrow('interrupted delivery');
    } finally {
      restore();
    }
    const commit = sh(repo, 'rev-parse', 'HEAD');
    // The checkout already happened, so the journal proves nothing about the file: the user
    // brings the delivered path back to the commit before the delivery and stages that.
    sh(repo, 'checkout', 'HEAD^', '--', 'app.ts');
    const staged = sh(repo, 'rev-parse', ':app.ts');
    const index = indexState(repo);
    expect(await deliver(req)).toMatchObject({ kind: 'applied', commit });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(commit);
    expect(sh(repo, 'rev-parse', ':app.ts')).toBe(staged);
    expect(indexState(repo)).toBe(index);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('app.ts');
    // The include paths of the interrupted delivery are still delivered.
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan 2\n');
    expect(existsSync(join(repo, '.git', 'aip-commit-delivery.json'))).toBe(false);
  });

  it('keeps an original version the user re-staged into a delivered file on a retry', async () => {
    const { repo, change } = await setup(editApp);
    expect((await deliver(request(repo, change, { mode: 'commit' }))).kind).toBe('applied');
    const commit = sh(repo, 'rev-parse', 'HEAD');
    // The user brings the delivered file back to the commit before the delivery and stages it.
    sh(repo, 'checkout', 'HEAD^', '--', 'app.ts');
    const staged = sh(repo, 'rev-parse', ':app.ts');
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('app.ts');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'applied',
      commit,
    });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(commit);
    expect(sh(repo, 'rev-parse', ':app.ts')).toBe(staged);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('app.ts');
  });

  it('keeps a deleted file the user re-created and staged on a retry', async () => {
    const { repo, change } = await setup((tree) =>
      execFileSync('git', ['rm', '-q', 'other.ts'], { cwd: tree }),
    );
    expect((await deliver(request(repo, change, { mode: 'commit' }))).kind).toBe('applied');
    const commit = sh(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'other.ts'), 'other\n');
    sh(repo, 'add', 'other.ts');
    const staged = sh(repo, 'rev-parse', ':other.ts');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'applied',
      commit,
    });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(commit);
    expect(existsSync(join(repo, 'other.ts'))).toBe(true);
    expect(sh(repo, 'rev-parse', ':other.ts')).toBe(staged);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('other.ts');
  });

  it('keeps a later staged change of a delivered file on a retry', async () => {
    const { repo, change } = await setup(editApp);
    expect((await deliver(request(repo, change, { mode: 'commit' }))).kind).toBe('applied');
    const commit = sh(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'app.ts'), 'one\nEDITED\nthree\n');
    sh(repo, 'add', 'app.ts');
    const staged = sh(repo, 'rev-parse', ':app.ts');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'applied',
      commit,
    });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(commit);
    expect(sh(repo, 'rev-parse', ':app.ts')).toBe(staged);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nEDITED\nthree\n');
  });

  it('refuses a concurrent branch update and delivers on the new HEAD', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    const other = sh(repo, 'commit-tree', `${base}^{tree}`, '-p', base, '-m', 'concurrent');
    observeGit(({ args, cwd }) => {
      if (cwd !== repo || args[0] !== 'update-ref' || !published(args[1])) return;
      observeGit(null);
      sh(repo, 'update-ref', 'refs/heads/main', other, base);
    });
    try {
      expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
        kind: 'refused',
        reason: expect.stringContaining('changed'),
      });
    } finally {
      observeGit(null);
    }
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(other);
    expect(sh(repo, 'status', '--porcelain')).toBe('');
    expect(sh(repo, 'log', '--format=%s', '-2').split('\n')).toEqual(['concurrent', 'base']);
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'applied',
    });
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(other);
    expect(sh(repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('app.ts');
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
  });

  it('does not move a branch the user switched to mid-delivery and keeps both tips', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    sh(repo, 'branch', 'side');
    observeGit(({ args, cwd }) => {
      if (cwd !== repo || args[0] !== 'update-ref' || !published(args[1])) return;
      observeGit(null);
      // Another branch with the same tip: the delivery must not move it nor the branch it left.
      sh(repo, 'symbolic-ref', 'HEAD', 'refs/heads/side');
    });
    try {
      expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
        kind: 'refused',
        reason: expect.stringContaining('changed'),
      });
    } finally {
      observeGit(null);
    }
    expect(sh(repo, 'symbolic-ref', 'HEAD')).toBe('refs/heads/side');
    expect(sh(repo, 'rev-parse', 'refs/heads/main')).toBe(base);
    expect(sh(repo, 'rev-parse', 'refs/heads/side')).toBe(base);
    expect(sh(repo, 'status', '--porcelain')).toBe('');
    expect(sh(repo, 'log', '--format=%s', '-2').split('\n')).toEqual(['base']);
  });

  it('delivers after another Git process owned the index, without a second commit', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    const journal = join(repo, '.git', 'aip-commit-delivery.json');
    const lock = join(repo, '.git', 'index.lock');
    writeFileSync(lock, 'another Git owner\n');
    const outcome = await deliver(request(repo, change, { mode: 'commit' }));
    expect(outcome).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('the index is locked'),
      files: [],
    });
    // The checkout ran into the temporary index before the locked install was refused: the state
    // of the interrupted delivery is kept for the retry, which finishes it.
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(base);
    expect(JSON.parse(readFileSync(journal, 'utf8')).phase).toBe('prepared');
    // The locked install never reached the index: app.ts still holds the commit before the run.
    const blob = sh(repo, 'rev-parse', 'HEAD:app.ts');
    expect(sh(repo, 'ls-files', '--stage', '--', 'app.ts')).toBe(`100644 ${blob} 0\tapp.ts`);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('');
    expect(sh(repo, 'diff', '--name-only')).toBe('app.ts');
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    rmSync(lock, { force: true });
    const retry = await deliver(request(repo, change, { mode: 'commit' }));
    expect(retry).toMatchObject({ kind: 'applied' });
    // One commit: the interrupted delivery is finished, not started over.
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(base);
    expect(sh(repo, 'log', '--format=%s', '-2').split('\n')).toHaveLength(2);
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe((retry as { commit: string }).commit);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('');
    expect(existsSync(journal)).toBe(false);
  });

  it('does not stage the delivery on a branch the user switched to mid-delivery', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    sh(repo, 'branch', 'side');
    // HEAD moves to another branch between the check and the two-tree checkout.
    const restore = watch(
      repo,
      (args) => args[0] === 'read-tree' && args[1] === '-m',
      (repository) => {
        sh(repository, 'symbolic-ref', 'HEAD', 'refs/heads/side');
        return Promise.resolve();
      },
    );
    try {
      expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
        kind: 'refused',
        reason: expect.stringContaining('changed'),
      });
    } finally {
      restore();
    }
    // Neither branch moved and the branch that was checked out keeps its own index and files.
    expect(sh(repo, 'symbolic-ref', 'HEAD')).toBe('refs/heads/side');
    expect(sh(repo, 'rev-parse', 'refs/heads/main')).toBe(base);
    expect(sh(repo, 'rev-parse', 'refs/heads/side')).toBe(base);
    expect(sh(repo, 'status', '--porcelain')).toBe('');
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('');
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect(sh(repo, 'log', '--format=%s', '-2').split('\n')).toEqual(['base']);
    expect(existsSync(join(repo, '.git', 'aip-commit-delivery.json'))).toBe(false);
  });

  it('never finishes the journal of another run and keeps its journal', async () => {
    const editBoth = (tree: string) => {
      writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\n');
      writeFileSync(join(tree, 'plans', 'plan.md'), 'plan 2\n');
    };
    const { repo, change } = await setup(editBoth, ['plans/']);
    const journal = join(repo, '.git', 'aip-commit-delivery.json');
    const first = request(repo, change, { mode: 'commit', include: ['plans/'] });
    const restore = interrupt(repo, (args) => args[1] === '--3way' && !args.includes('--cached'));
    try {
      await expect(deliver(first)).rejects.toThrow('interrupted delivery');
    } finally {
      restore();
    }
    const contents = readFileSync(journal, 'utf8');
    const commit = sh(repo, 'rev-parse', 'HEAD');
    // Another delivery must not read the journal of the first as its own, apply its include patch
    // or retire the record the first delivery needs to finish.
    const second = request(repo, change, {
      mode: 'commit',
      include: ['plans/'],
      runRef: 'refs/aip/next/run',
    });
    expect(await deliver(second)).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('another run'),
    });
    expect(readFileSync(journal, 'utf8')).toBe(contents);
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan\n');
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(commit);
    // The interrupted delivery still finishes its own include paths.
    expect(await deliver(first)).toMatchObject({ kind: 'applied', commit });
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan 2\n');
    expect(existsSync(journal)).toBe(false);
  });

  it('refuses when the index changes during the delivery and keeps the staging', async () => {
    const { repo, change } = await setup(editApp);
    const head = sh(repo, 'rev-parse', 'HEAD');
    observeGit(({ args, cwd }) => {
      if (cwd !== repo || args[0] !== 'write-tree') return;
      observeGit(null);
      writeFileSync(join(repo, 'app.ts'), 'one\nLATE\nthree\n');
      sh(repo, 'add', 'app.ts');
    });
    try {
      expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
        kind: 'refused',
        reason: expect.stringContaining('changed during the delivery'),
        files: ['app.ts'],
      });
    } finally {
      observeGit(null);
    }
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('app.ts');
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nLATE\nthree\n');
  });

  it('commits run deletions and renames while keeping a staged deletion of another file', async () => {
    const { repo, change } = await setup((tree) => {
      execFileSync('git', ['mv', 'old.ts', 'renamed.ts'], { cwd: tree });
      execFileSync('git', ['rm', '-q', 'other.ts'], { cwd: tree });
      writeFileSync(join(tree, 'new.ts'), 'new\n');
    });
    execFileSync('git', ['rm', '-q', 'logo.bin'], { cwd: repo });
    const outcome = await deliver(request(repo, change, { mode: 'commit' }));
    expect(outcome).toMatchObject({ kind: 'applied', files: expect.arrayContaining(['new.ts']) });
    expect(
      sh(repo, 'show', '--name-only', '--no-renames', '--format=', 'HEAD').split('\n').sort(),
    ).toEqual(['new.ts', 'old.ts', 'other.ts', 'renamed.ts']);
    expect(sh(repo, 'ls-tree', '--name-only', 'HEAD', 'old.ts')).toBe('');
    expect(sh(repo, 'ls-tree', '--name-only', 'HEAD', 'other.ts')).toBe('');
    expect(sh(repo, 'ls-tree', '--name-only', 'HEAD', 'logo.bin')).toBe('logo.bin');
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('logo.bin');
    expect(() => sh(repo, 'rev-parse', ':logo.bin')).toThrow();
  });

  it('commits the deletion of clean symbolic links whose targets exist or are missing', async () => {
    const { repo, change } = await setup(
      (tree) => execFileSync('git', ['rm', '-q', 'link-exists', 'link-missing'], { cwd: tree }),
      [],
      (dir) => {
        writeFileSync(join(dir, 'target.txt'), 'target\n');
        symlinkSync('target.txt', join(dir, 'link-exists'));
        symlinkSync('gone.txt', join(dir, 'link-missing'));
        sh(dir, 'add', 'target.txt', 'link-exists', 'link-missing');
        sh(dir, 'commit', '-q', '-m', 'links');
      },
    );
    const outcome = await deliver(request(repo, change, { mode: 'commit' }));
    expect(outcome).toEqual({
      kind: 'applied',
      files: ['link-exists', 'link-missing'],
      conflicts: [],
      commit: expect.any(String),
      userEdits: [],
    });
    expect(sh(repo, 'ls-tree', '--name-only', 'HEAD', 'link-exists')).toBe('');
    expect(sh(repo, 'ls-tree', '--name-only', 'HEAD', 'link-missing')).toBe('');
    expect(existsSync(join(repo, 'link-exists'))).toBe(false);
    expect(existsSync(join(repo, 'link-missing'))).toBe(false);
    expect(readFileSync(join(repo, 'target.txt'), 'utf8')).toBe('target\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('');
    expect(sh(repo, 'write-tree')).toBe(sh(repo, 'rev-parse', 'HEAD^{tree}'));
  });

  it('refuses a run file that exists untracked and names it', async () => {
    const { repo, change } = await setup((tree) => writeFileSync(join(tree, 'new.ts'), 'run\n'));
    writeFileSync(join(repo, 'new.ts'), 'mine\n');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'refused',
      files: ['new.ts'],
    });
    expect(readFileSync(join(repo, 'new.ts'), 'utf8')).toBe('mine\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('?? new.ts');
  });

  it('refuses a run file that collides with an untracked directory', async () => {
    const { repo, change } = await setup((tree) => writeFileSync(join(tree, 'new.ts'), 'run\n'));
    mkdirSync(join(repo, 'new.ts'));
    writeFileSync(join(repo, 'new.ts', 'inner.txt'), 'mine\n');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'refused',
      files: ['new.ts/inner.txt'],
    });
    expect(readFileSync(join(repo, 'new.ts', 'inner.txt'), 'utf8')).toBe('mine\n');
  });

  it('refuses a run file that collides with an ignored file', async () => {
    const { repo, change } = await setup((tree) =>
      writeFileSync(join(tree, 'secret.txt'), 'run\n'),
    );
    writeFileSync(join(repo, '.gitignore'), 'plans/\nsecret.txt\n');
    writeFileSync(join(repo, 'secret.txt'), 'mine\n');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'refused',
      files: ['secret.txt'],
    });
    expect(readFileSync(join(repo, 'secret.txt'), 'utf8')).toBe('mine\n');
  });

  it('refuses a run file that would swallow a staged path below it', async () => {
    const { repo, change } = await setup((tree) => writeFileSync(join(tree, 'new.ts'), 'run\n'));
    mkdirSync(join(repo, 'new.ts'));
    writeFileSync(join(repo, 'new.ts', 'inner.txt'), 'mine\n');
    sh(repo, 'add', '--', 'new.ts/inner.txt');
    rmSync(join(repo, 'new.ts'), { recursive: true });
    const index = sh(repo, 'write-tree');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'refused',
      files: ['new.ts/inner.txt'],
    });
    expect(sh(repo, 'write-tree')).toBe(index);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('new.ts/inner.txt');
    expect(existsSync(join(repo, 'new.ts'))).toBe(false);
  });

  it('refuses a run path that needs a directory where an ignored file is', async () => {
    const { repo, change } = await setup((tree) => {
      mkdirSync(join(tree, 'p'));
      writeFileSync(join(tree, 'p', 'q'), 'run\n');
    });
    writeFileSync(join(repo, '.gitignore'), 'plans/\np\n');
    writeFileSync(join(repo, 'p'), 'mine\n');
    const head = sh(repo, 'rev-parse', 'HEAD');
    const index = sh(repo, 'write-tree');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'refused',
      files: ['p'],
    });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(repo, 'write-tree')).toBe(index);
    expect(readFileSync(join(repo, 'p'), 'utf8')).toBe('mine\n');
  });

  it('commits a file literally named *.txt without the user file it would match', async () => {
    const { repo, change } = await setup(
      (tree) => writeFileSync(join(tree, '*.txt'), 'run\n'),
      [],
      (dir) => {
        writeFileSync(join(dir, 'private.txt'), 'base\n');
        sh(dir, 'add', 'private.txt');
        sh(dir, 'commit', '-q', '-m', 'private');
      },
    );
    writeFileSync(join(repo, 'private.txt'), 'staged\n');
    sh(repo, 'add', 'private.txt');
    writeFileSync(join(repo, 'private.txt'), 'staged\ntail\n');
    const staged = sh(repo, 'rev-parse', ':private.txt');
    const outcome = await deliver(request(repo, change, { mode: 'commit' }));
    expect(outcome).toMatchObject({ kind: 'applied', files: ['*.txt'] });
    expect(sh(repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('*.txt');
    expect(sh(repo, 'show', 'HEAD:private.txt')).toBe('base');
    expect(sh(repo, 'rev-parse', ':private.txt')).toBe(staged);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('private.txt');
    expect(sh(repo, 'diff', '--name-only')).toBe('private.txt');
    expect(readFileSync(join(repo, 'private.txt'), 'utf8')).toBe('staged\ntail\n');
    expect(readFileSync(join(repo, '*.txt'), 'utf8')).toBe('run\n');
  });

  it('does not commit when forced into conflicts', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'app.ts'), 'one\ncommitted\nthree\n');
    sh(repo, 'commit', '-q', '-am', 'conflicting');
    const outcome = await deliver(request(repo, change, { mode: 'commit', force: true }));
    expect(outcome).toMatchObject({ kind: 'applied', conflicts: ['app.ts'], commit: null });
    expect(sh(repo, 'log', '-1', '--format=%s')).toBe('conflicting');
  });

  it('creates a visible branch and leaves the working tree as it is', async () => {
    const { repo, change } = await setup(editApp);
    expect((await deliver(request(repo, change, { mode: 'branch' }))).kind).toBe('applied');
    expect(sh(repo, 'branch', '--list', 'aip/*')).toBe('aip/run000000003');
    expect(sh(repo, 'show', 'aip/run000000003:app.ts')).toContain('TWO');
    expect(sh(repo, 'status', '--porcelain')).toBe('');
  });

  it('never rewrites an include path a user brought back after a finished delivery', async () => {
    const editBoth = (tree: string) => {
      writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\n');
      writeFileSync(join(tree, 'plans', 'plan.md'), 'plan 2\n');
    };
    const { repo, change } = await setup(editBoth, ['plans/']);
    const req = request(repo, change, { mode: 'commit', include: ['plans/'] });
    expect(await deliver(req)).toMatchObject({ kind: 'applied' });
    const commit = sh(repo, 'rev-parse', 'HEAD');
    const refs = sh(repo, 'show-ref');
    // The finished delivery is known: the user moves the ignored include path back before the run.
    writeFileSync(join(repo, 'plans', 'plan.md'), 'plan\n');
    const index = indexState(repo);
    expect(await deliver(req)).toMatchObject({ kind: 'applied', commit });
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan\n');
    expect(indexState(repo)).toBe(index);
    expect(sh(repo, 'show-ref')).toBe(refs);
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(commit);
    expect(sh(repo, 'log', '--format=%s', '-2').split('\n')).toHaveLength(2);
    expect(existsSync(join(repo, '.git', 'aip-commit-delivery.json'))).toBe(false);
  });

  it('remembers a finished delivery after many later ones and keeps its include path', async () => {
    const editBoth = (tree: string) => {
      writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\n');
      writeFileSync(join(tree, 'plans', 'plan.md'), 'plan 2\n');
    };
    const { repo, change } = await setup(editBoth, ['plans/']);
    const req = request(repo, change, { mode: 'commit', include: ['plans/'] });
    expect(await deliver(req)).toMatchObject({ kind: 'applied' });
    const commit = sh(repo, 'rev-parse', 'HEAD');
    // Far more later deliveries than any fixed record size, none touching the paths of the run.
    // One of them creates a commit; the others deliver a result HEAD already holds, which is what
    // a later delivery records as finished as well.
    const from = sh(repo, 'rev-parse', 'HEAD');
    const to = commitFile(repo, from, 'later.txt', 'later\n');
    expect(
      await deliver({
        ...request(repo, { group: 'a', from, to }),
        mode: 'commit',
        runRef: `${RUN}-later`,
      }),
    ).toMatchObject({ kind: 'applied' });
    for (let number = 0; number < 31; number += 1) {
      expect(
        await deliver({
          ...request(repo, { group: 'a', from, to }),
          mode: 'commit',
          runRef: `${RUN}-later-${number}`,
        }),
      ).toMatchObject({ kind: 'applied' });
    }
    // The user brings the ignore include path back before the run: the finished delivery is not lost.
    writeFileSync(join(repo, 'plans', 'plan.md'), 'plan\n');
    const head = sh(repo, 'rev-parse', 'HEAD');
    const refs = sh(repo, 'show-ref');
    const index = indexState(repo);
    expect(await deliver(req)).toMatchObject({ kind: 'applied', commit });
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan\n');
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(repo, 'show-ref')).toBe(refs);
    expect(indexState(repo)).toBe(index);
    expect(existsSync(join(repo, '.git', 'aip-commit-delivery.json'))).toBe(false);
  });

  it('never writes the include paths of a published delivery on another branch', async () => {
    const editBoth = (tree: string) => {
      writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\n');
      writeFileSync(join(tree, 'plans', 'plan.md'), 'plan 2\n');
    };
    const { repo, change } = await setup(editBoth, ['plans/']);
    const req = request(repo, change, { mode: 'commit', include: ['plans/'] });
    const journalPath = join(repo, '.git', 'aip-commit-delivery.json');
    // A stop after the branch moved and the journal reached its published phase, before include.
    const restore = interrupt(repo, (args) => args[1] === '--3way' && !args.includes('--cached'));
    try {
      await expect(deliver(req)).rejects.toThrow('interrupted delivery');
    } finally {
      restore();
    }
    const commit = sh(repo, 'rev-parse', 'HEAD');
    const contents = readFileSync(journalPath, 'utf8');
    sh(repo, 'branch', 'side');
    sh(repo, 'symbolic-ref', 'HEAD', 'refs/heads/side');
    const refs = sh(repo, 'show-ref');
    const index = indexState(repo);
    expect(await deliver(req)).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('another branch'),
    });
    expect(readFileSync(journalPath, 'utf8')).toBe(contents);
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan\n');
    expect(sh(repo, 'show-ref')).toBe(refs);
    expect(indexState(repo)).toBe(index);
    // Back on the branch the delivery was published to: the include path and the record finish.
    sh(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    expect(await deliver(req)).toMatchObject({ kind: 'applied', commit });
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan 2\n');
    expect(existsSync(journalPath)).toBe(false);
  });

  it('keeps the record on another branch even after the delivery branch is gone', async () => {
    const editBoth = (tree: string) => {
      writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\n');
      writeFileSync(join(tree, 'plans', 'plan.md'), 'plan 2\n');
    };
    const { repo, change } = await setup(editBoth, ['plans/']);
    const req = request(repo, change, { mode: 'commit', include: ['plans/'] });
    const journalPath = join(repo, '.git', 'aip-commit-delivery.json');
    // A stop after the branch moved and the journal reached its published phase, before include.
    const restore = interrupt(repo, (args) => args[1] === '--3way' && !args.includes('--cached'));
    try {
      await expect(deliver(req)).rejects.toThrow('interrupted delivery');
    } finally {
      restore();
    }
    const commit = sh(repo, 'rev-parse', 'HEAD');
    const contents = readFileSync(journalPath, 'utf8');
    // The user moves to another branch at the parent and removes the branch of the delivery.
    sh(repo, 'branch', 'other', `${commit}^`);
    sh(repo, 'symbolic-ref', 'HEAD', 'refs/heads/other');
    sh(repo, 'branch', '-D', 'main');
    const refs = sh(repo, 'show-ref');
    const index = indexState(repo);
    const content = readFileSync(join(repo, 'app.ts'), 'utf8');
    expect(await deliver(req)).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('another branch'),
      files: [],
    });
    // Nothing is written on the other branch and the record of the original branch stays.
    expect(sh(repo, 'symbolic-ref', 'HEAD')).toBe('refs/heads/other');
    expect(sh(repo, 'show-ref')).toBe(refs);
    expect(indexState(repo)).toBe(index);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe(content);
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan\n');
    expect(readFileSync(journalPath, 'utf8')).toBe(contents);
  });

  it('holds the delivery until the include paths of a retry are written', async () => {
    const editBoth = (tree: string) => {
      writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\n');
      writeFileSync(join(tree, 'plans', 'plan.md'), 'plan 2\n');
    };
    const { repo, change } = await setup(editBoth, ['plans/']);
    const req = request(repo, change, { mode: 'commit', include: ['plans/'] });
    const interrupted = interrupt(
      repo,
      (args) => args[1] === '--3way' && !args.includes('--cached'),
    );
    try {
      await expect(deliver(req)).rejects.toThrow('interrupted delivery');
    } finally {
      interrupted();
    }
    let resume!: () => void;
    let reached!: () => void;
    const paused = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const include = watch(
      repo,
      (args) => args[1] === '--3way' && !args.includes('--cached'),
      async () => {
        reached();
        await gate;
      },
    );
    const first = deliver(req);
    try {
      await paused;
      // The first retry still owns the delivery while its include path is being written.
      await expect(deliver(req)).rejects.toThrow('in progress');
      expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan\n');
    } finally {
      resume();
      include();
    }
    expect(await first).toMatchObject({ kind: 'applied' });
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan 2\n');
  });

  it('keeps a directory a user put where an interrupted delivery deleted a file', async () => {
    const { repo, change } = await setup((tree) =>
      execFileSync('git', ['rm', '-q', 'other.ts'], { cwd: tree }),
    );
    const base = sh(repo, 'rev-parse', 'HEAD');
    const req = request(repo, change, { mode: 'commit' });
    const journalPath = join(repo, '.git', 'aip-commit-delivery.json');
    // A stop between the two-tree checkout and the branch update: the file is already gone.
    const restore = interrupt(repo, (args) => args[0] === 'update-ref');
    try {
      await expect(deliver(req)).rejects.toThrow('interrupted delivery');
    } finally {
      restore();
    }
    expect(existsSync(journalPath)).toBe(true);
    // The user puts a directory with their own file in the place of the deleted path.
    mkdirSync(join(repo, 'other.ts'));
    writeFileSync(join(repo, 'other.ts', 'private.txt'), 'mine\n');
    const index = indexState(repo);
    const contents = readFileSync(journalPath, 'utf8');
    expect(await deliver(req)).toMatchObject({ kind: 'refused', files: ['other.ts'] });
    expect(readFileSync(join(repo, 'other.ts', 'private.txt'), 'utf8')).toBe('mine\n');
    expect(indexState(repo)).toBe(index);
    expect(readFileSync(journalPath, 'utf8')).toBe(contents);
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(base);
    // Once the directory is out of the way, the retry restores the path and delivers.
    rmSync(join(repo, 'other.ts'), { recursive: true });
    expect(await deliver(req)).toMatchObject({ kind: 'applied' });
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(base);
    expect(existsSync(join(repo, 'other.ts'))).toBe(false);
    expect(existsSync(journalPath)).toBe(false);
  });

  it('keeps the record of a delivery it could not restore on another branch', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    sh(repo, 'branch', 'side');
    const journalPath = join(repo, '.git', 'aip-commit-delivery.json');
    const lock = join(repo, '.git', 'index.lock');
    const baseIndex = indexState(repo);
    // After the checkout the user switches to another branch and holds the index while it reverts.
    const original = runner.runGit;
    let reads = 0;
    const spy = vi.spyOn(runner, 'runGit').mockImplementation(async (repository, args, options) => {
      if (repository === repo && args[0] === 'symbolic-ref' && args[1] === '-q') {
        reads += 1;
        // The check that follows the two-tree checkout of the delivery.
        if (reads === 3) {
          sh(repository, 'symbolic-ref', 'HEAD', 'refs/heads/side');
          writeFileSync(lock, 'another Git owner\n');
        }
      }
      return original(repository, args, options);
    });
    const req = request(repo, change, { mode: 'commit' });
    let outcome;
    try {
      outcome = await deliver(req);
    } finally {
      spy.mockRestore();
    }
    expect(outcome).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('could not restore your index'),
      files: ['app.ts'],
    });
    expect(sh(repo, 'symbolic-ref', 'HEAD')).toBe('refs/heads/side');
    expect(sh(repo, 'rev-parse', 'refs/heads/main')).toBe(base);
    // The record of the unfinished delivery stays: the other branch still holds its staged patch.
    const contents = readFileSync(journalPath, 'utf8');
    expect(contents).toContain('"phase":"update"');
    expect(indexState(repo)).not.toBe(baseIndex);
    rmSync(lock, { force: true });
    // Still on the other branch: the retry must not publish the run there nor retire the record.
    const sideIndex = indexState(repo);
    expect(await deliver(req)).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('another branch'),
      files: [],
    });
    expect(sh(repo, 'symbolic-ref', 'HEAD')).toBe('refs/heads/side');
    expect(sh(repo, 'rev-parse', 'refs/heads/side')).toBe(base);
    expect(sh(repo, 'rev-parse', 'refs/heads/main')).toBe(base);
    expect(indexState(repo)).toBe(sideIndex);
    expect(readFileSync(journalPath, 'utf8')).toBe(contents);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    // Back on the branch of the delivery: the retry restores the paths and delivers once.
    sh(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    expect(await deliver(req)).toMatchObject({ kind: 'applied' });
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(base);
    expect(sh(repo, 'rev-parse', 'refs/heads/side')).toBe(base);
    expect(sh(repo, 'write-tree')).toBe(sh(repo, 'rev-parse', 'HEAD^{tree}'));
    expect(sh(repo, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(existsSync(journalPath)).toBe(false);
  });

  it('keeps a working copy that may be the run result when the index holds the parent', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    const journalPath = join(repo, '.git', 'aip-commit-delivery.json');
    const req = request(repo, change, { mode: 'commit' });
    // A stop between the working files and the index of the two-tree checkout.
    const restore = interrupt(repo, (args) => args[0] === 'update-ref');
    try {
      await expect(deliver(req)).rejects.toThrow('interrupted delivery');
    } finally {
      restore();
    }
    // The index again names the commit before the delivery while the file holds the run result:
    // nothing proves whether the checkout or the user wrote that content, so it is never rewritten.
    sh(repo, 'read-tree', base);
    const index = indexState(repo);
    const contents = readFileSync(journalPath, 'utf8');
    expect(await deliver(req)).toMatchObject({ kind: 'refused', files: ['app.ts'] });
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(base);
    expect(indexState(repo)).toBe(index);
    expect(readFileSync(journalPath, 'utf8')).toBe(contents);
    // The user brings the file back to the parent content: the delivery restarts and commits once.
    sh(repo, 'checkout', '--', 'app.ts');
    expect(await deliver(req)).toMatchObject({ kind: 'applied' });
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(base);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('');
    expect(existsSync(journalPath)).toBe(false);
  });

  it('refuses a file the user edits after the delivery checked it, without staging it', async () => {
    const { repo, change } = await setup(editApp);
    const head = sh(repo, 'rev-parse', 'HEAD');
    const blob = sh(repo, 'rev-parse', 'HEAD:app.ts');
    // The delivery checked the file and prepares its commit; the user edits it without staging.
    const restore = watch(
      repo,
      (args) => args[0] === 'commit-tree',
      async (repository) => {
        writeFileSync(join(repository, 'app.ts'), 'one\nLATE\nthree\n');
      },
    );
    let outcome;
    try {
      outcome = await deliver(request(repo, change, { mode: 'commit' }));
    } finally {
      restore();
    }
    expect(outcome).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('changed during the delivery'),
      files: ['app.ts'],
    });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    // The edit is not staged: the index still records the file of the commit before the delivery.
    expect(sh(repo, 'ls-files', '--stage', '--', 'app.ts')).toBe(`100644 ${blob} 0\tapp.ts`);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('');
    expect(sh(repo, 'diff', '--name-only')).toBe('app.ts');
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nLATE\nthree\n');
    expect(existsSync(join(repo, '.git', 'aip-commit-delivery.json'))).toBe(false);
    // The unpublished edit is refused by name until the user takes it back.
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'refused',
      files: ['app.ts'],
    });
    writeFileSync(join(repo, 'app.ts'), 'one\ntwo\nthree\n');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'applied',
    });
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(head);
  });

  it('refuses a file edited between the clean check and the index refresh without staging it', async () => {
    const { repo, change } = await setup(editApp);
    const head = sh(repo, 'rev-parse', 'HEAD');
    const blob = sh(repo, 'rev-parse', 'HEAD:app.ts');
    const index = indexState(repo);
    const journal = join(repo, '.git', 'aip-commit-delivery.json');
    // The delivery found the file clean and is about to refresh the index; the user edits it then.
    const restore = watch(
      repo,
      (args) => args[0] === 'update-index' && args.includes('--refresh'),
      async (repository) => {
        writeFileSync(join(repository, 'app.ts'), 'one\nLATE\nthree\n');
      },
    );
    let outcome;
    try {
      outcome = await deliver(request(repo, change, { mode: 'commit' }));
    } finally {
      restore();
    }
    expect(outcome).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('changed during the delivery'),
      files: ['app.ts'],
    });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    // The refresh touched stat data only: the late content never reached the index.
    expect(indexState(repo)).toBe(index);
    expect(sh(repo, 'rev-parse', ':app.ts')).toBe(blob);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('');
    expect(sh(repo, 'diff', '--name-only')).toBe('app.ts');
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nLATE\nthree\n');
    expect(existsSync(journal)).toBe(false);
    // The user keeps the edit or takes it back; the next delivery follows the index again.
    writeFileSync(join(repo, 'app.ts'), 'one\ntwo\nthree\n');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'applied',
    });
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(head);
  });

  it('keeps a late edit equal to the run result when another process owns the index', async () => {
    const { repo, change } = await setup(editApp);
    const head = sh(repo, 'rev-parse', 'HEAD');
    const index = indexState(repo);
    const journal = join(repo, '.git', 'aip-commit-delivery.json');
    const lock = join(repo, '.git', 'index.lock');
    // Immediately before the two-tree checkout the user writes exactly the result of the run into
    // the file without staging it, and another Git process holds the index: nothing of the
    // delivery reaches the index or the file.
    const restore = watch(
      repo,
      (args) => args[0] === 'read-tree' && args[1] === '-m',
      async (repository) => {
        writeFileSync(join(repository, 'app.ts'), 'one\nTWO\nthree\n');
        writeFileSync(lock, 'another Git owner\n');
      },
    );
    let outcome;
    try {
      outcome = await deliver(request(repo, change, { mode: 'commit' }));
    } finally {
      restore();
    }
    // The content of the file is no proof that the checkout wrote it: it is kept and named, while
    // HEAD, the index and the file stay as the user left them.
    expect(outcome).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('could not update your working tree'),
      files: ['app.ts'],
    });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(indexState(repo)).toBe(index);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('');
    expect(sh(repo, 'diff', '--name-only')).toBe('app.ts');
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(existsSync(journal)).toBe(true);
    // The retry after the lock is gone keeps the same file instead of rewriting it either.
    rmSync(lock, { force: true });
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'refused',
      files: ['app.ts'],
    });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(indexState(repo)).toBe(index);
    expect(sh(repo, 'diff', '--name-only')).toBe('app.ts');
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(existsSync(journal)).toBe(true);
    expect(sh(repo, 'log', '--format=%s').split('\n')).toEqual(['base']);
    // The user takes the late edit back: the interrupted delivery restarts and commits once.
    sh(repo, 'checkout', '--', 'app.ts');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'applied',
    });
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(head);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('');
    expect(existsSync(journal)).toBe(false);
  });

  it('refuses a staged copy of the run result when the checkout could not run', async () => {
    const { repo, change } = await setup(editApp);
    const head = sh(repo, 'rev-parse', 'HEAD');
    const journal = join(repo, '.git', 'aip-commit-delivery.json');
    const ledger = join(repo, '.git', 'aip-commit-delivery-done.json');
    const lock = join(repo, '.git', 'index.lock');
    // The two-tree checkout cannot start: nothing of the delivery reaches the index or the file.
    const restore = watch(
      repo,
      (args) => args[0] === 'read-tree' && args[1] === '-m',
      async (repository) => {
        writeFileSync(join(repository, 'app.ts'), 'one\nTWO\nthree\n');
        writeFileSync(lock, 'another Git owner\n');
      },
    );
    let outcome;
    try {
      outcome = await deliver(request(repo, change, { mode: 'commit' }));
    } finally {
      restore();
    }
    expect(outcome).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('could not update your working tree'),
      files: ['app.ts'],
    });
    // The lock is gone and the user stages exactly the content of the run. The record of the
    // delivery has never reached its checkout phase, so this entry and this file are the user's:
    // the retry must neither revert them nor take them for an untouched state.
    expect(JSON.parse(readFileSync(journal, 'utf8')).phase).toBe('prepared');
    rmSync(lock, { force: true });
    sh(repo, 'add', 'app.ts');
    const index = indexState(repo);
    const contents = readFileSync(journal, 'utf8');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('your own content'),
      files: ['app.ts'],
    });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(indexState(repo)).toBe(index);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('app.ts');
    expect(sh(repo, 'diff', '--name-only')).toBe('');
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(readFileSync(journal, 'utf8')).toBe(contents);
    expect(existsSync(ledger)).toBe(false);
    expect(sh(repo, 'log', '--format=%s').split('\n')).toEqual(['base']);
    // The user takes the staging and the edit back: the retry commits once, without a duplicate.
    sh(repo, 'reset', '-q', '--', 'app.ts');
    sh(repo, 'checkout', '--', 'app.ts');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'applied',
    });
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(head);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('');
    expect(existsSync(journal)).toBe(false);
  });

  it('finishes an interrupted checkout on a retry without a second commit', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    const gitDir = join(repo, '.git');
    const journal = join(gitDir, 'aip-commit-delivery.json');
    const req = request(repo, change, { mode: 'commit' });
    // Unrelated work of the user stays staged and unstaged across the interruption.
    writeFileSync(join(repo, 'notes.md'), 'mine\n');
    sh(repo, 'add', 'notes.md');
    writeFileSync(join(repo, 'notes.md'), 'mine\nmore\n');
    const staged = sh(repo, 'rev-parse', ':notes.md');
    // A stop after the two-tree checkout wrote its temporary index and the files, before the
    // checkout was recorded in the journal: the record still names the phase before it.
    const restore = interrupt(repo, (args) => args[0] === 'read-tree' && args[1] === '-m', true);
    try {
      await expect(deliver(req)).rejects.toThrow('interrupted delivery');
    } finally {
      restore();
    }
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(base);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(JSON.parse(readFileSync(journal, 'utf8')).phase).toBe('prepared');
    const proofs = readdirSync(gitDir).filter((name) => name.endsWith('.index'));
    expect(proofs).toHaveLength(1);
    // The retry without any manual step finishes the interrupted delivery, exactly once.
    const resumed = await deliver(req);
    expect(resumed).toMatchObject({ kind: 'applied' });
    expect(sh(repo, 'log', '--format=%s', '-2').split('\n')).toHaveLength(2);
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(base);
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe((resumed as { commit: string }).commit);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('AM notes.md');
    expect(sh(repo, 'rev-parse', ':notes.md')).toBe(staged);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('notes.md');
    expect(sh(repo, 'diff', '--name-only')).toBe('notes.md');
    expect(readFileSync(join(repo, 'notes.md'), 'utf8')).toBe('mine\nmore\n');
    expect(existsSync(journal)).toBe(false);
    expect(readdirSync(gitDir).filter((name) => name.endsWith('.index'))).toEqual([]);
  });

  it('refuses a run file staged between the overlap check and the checkout', async () => {
    const { repo, change } = await setup(editApp);
    const head = sh(repo, 'rev-parse', 'HEAD');
    const journal = join(repo, '.git', 'aip-commit-delivery.json');
    const req = request(repo, change, { mode: 'commit' });
    // Directly before the two-tree checkout the user stages exactly the result of the run, with
    // no lock held: the checkout must not take that entry for its own work.
    const restore = watch(
      repo,
      (args) => args[0] === 'read-tree' && args[1] === '-m',
      async (repository) => {
        writeFileSync(join(repository, 'app.ts'), 'one\nTWO\nthree\n');
        sh(repository, 'add', 'app.ts');
      },
    );
    let outcome;
    try {
      outcome = await deliver(req);
    } finally {
      restore();
    }
    expect(outcome).toMatchObject({ kind: 'refused', files: ['app.ts'] });
    // HEAD, the full index and the working file stay exactly as the user staged them.
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('app.ts');
    expect(sh(repo, 'diff', '--name-only')).toBe('');
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(JSON.parse(readFileSync(journal, 'utf8')).phase).toBe('prepared');
    const index = indexState(repo);
    const contents = readFileSync(journal, 'utf8');
    // The retry refuses the same way and keeps the staged work of the user untouched.
    expect(await deliver(req)).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('your own content'),
      files: ['app.ts'],
    });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(indexState(repo)).toBe(index);
    expect(sh(repo, 'diff', '--cached', '--name-only')).toBe('app.ts');
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(readFileSync(journal, 'utf8')).toBe(contents);
    expect(existsSync(join(repo, '.git', 'aip-commit-delivery-done.json'))).toBe(false);
    expect(sh(repo, 'log', '--format=%s').split('\n')).toEqual(['base']);
    // Taking the staging back lets the delivery commit once.
    sh(repo, 'reset', '-q', '--', 'app.ts');
    sh(repo, 'checkout', '--', 'app.ts');
    expect(await deliver(req)).toMatchObject({ kind: 'applied' });
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(head);
    expect(sh(repo, 'status', '--porcelain')).toBe('');
    expect(existsSync(journal)).toBe(false);
  });

  it('finishes an interrupted install attributed by the left-behind index lock', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    const gitDir = join(repo, '.git');
    const journal = join(gitDir, 'aip-commit-delivery.json');
    const lock = join(gitDir, 'index.lock');
    const req = request(repo, change, { mode: 'commit' });
    // Unrelated work of the user stays staged and unstaged across the interruption.
    writeFileSync(join(repo, 'notes.md'), 'mine\n');
    sh(repo, 'add', 'notes.md');
    writeFileSync(join(repo, 'notes.md'), 'mine\nmore\n');
    const staged = sh(repo, 'rev-parse', ':notes.md');
    // A stop after the two-tree checkout wrote its temporary index and the files, before the
    // entries of the delivery reached the user's index.
    const restore = interrupt(repo, (args) => args[0] === 'read-tree' && args[1] === '-m', true);
    try {
      await expect(deliver(req)).rejects.toThrow('interrupted delivery');
    } finally {
      restore();
    }
    const record = JSON.parse(readFileSync(journal, 'utf8'));
    expect(record.phase).toBe('prepared');
    // Imitate the killed install: the entries of the delivery land in the user's index.
    const oid = sh(repo, 'rev-parse', `${record.commit}:app.ts`);
    execFileSync('git', ['update-index', '--index-info'], {
      cwd: repo,
      input: `100644 ${oid}\tapp.ts\n`,
    });
    // Without the lock the same entries are unproven: the retry refuses and keeps everything.
    const head = sh(repo, 'rev-parse', 'HEAD');
    const index = indexState(repo);
    const contents = readFileSync(journal, 'utf8');
    expect(await deliver(req)).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('your index changed for its files'),
      files: ['app.ts'],
    });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(indexState(repo)).toBe(index);
    expect(readFileSync(journal, 'utf8')).toBe(contents);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    // The delivery's own index lock survived the stop: it proves no Git process wrote the index
    // after the entries landed, so the retry finishes the delivery with its single commit.
    writeFileSync(lock, record.checkout.token);
    const resumed = await deliver(req);
    expect(resumed).toMatchObject({ kind: 'applied' });
    expect(sh(repo, 'log', '--format=%s', '-2').split('\n')).toHaveLength(2);
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(base);
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe((resumed as { commit: string }).commit);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('AM notes.md');
    expect(sh(repo, 'rev-parse', ':notes.md')).toBe(staged);
    expect(readFileSync(join(repo, 'notes.md'), 'utf8')).toBe('mine\nmore\n');
    expect(existsSync(journal)).toBe(false);
    expect(readdirSync(gitDir).filter((name) => name.endsWith('.index'))).toEqual([]);
  });

  it('finishes a stop between the update record and the lock release without manual steps', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    const gitDir = join(repo, '.git');
    const journal = join(gitDir, 'aip-commit-delivery.json');
    const lock = join(gitDir, 'index.lock');
    const req = request(repo, change, { mode: 'commit' });
    // Unrelated work of the user stays staged and unstaged across the interruption.
    writeFileSync(join(repo, 'notes.md'), 'mine\n');
    sh(repo, 'add', 'notes.md');
    writeFileSync(join(repo, 'notes.md'), 'mine\nmore\n');
    const staged = sh(repo, 'rev-parse', ':notes.md');
    // A stop right after the two-tree checkout, before the install of the entries. From there the
    // killed process is imitated to the exact state of a stop between the `update` record of the
    // journal and the release of the index lock: the entries of the delivery land in the user's
    // index, the journal reaches its `update` phase and the delivery's own lock stays behind.
    const restore = interrupt(repo, (args) => args[0] === 'read-tree' && args[1] === '-m', true);
    try {
      await expect(deliver(req)).rejects.toThrow('interrupted delivery');
    } finally {
      restore();
    }
    const record = JSON.parse(readFileSync(journal, 'utf8'));
    expect(record.phase).toBe('prepared');
    const oid = sh(repo, 'rev-parse', `${record.commit}:app.ts`);
    execFileSync('git', ['update-index', '--index-info'], {
      cwd: repo,
      input: `100644 ${oid}\tapp.ts\n`,
    });
    writeFileSync(journal, JSON.stringify({ ...record, phase: 'update' }));
    writeFileSync(lock, record.checkout.token);
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(base);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    // A lock of anyone else is respected: the retry refuses and keeps every state as it is.
    writeFileSync(lock, 'another Git owner');
    const index = indexState(repo);
    const contents = readFileSync(journal, 'utf8');
    expect(await deliver(req)).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('the index is locked'),
      files: [],
    });
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(base);
    expect(indexState(repo)).toBe(index);
    expect(readFileSync(journal, 'utf8')).toBe(contents);
    expect(readFileSync(lock, 'utf8')).toBe('another Git owner');
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(readFileSync(join(repo, 'notes.md'), 'utf8')).toBe('mine\nmore\n');
    // The delivery's own lock survived the stop: the retry finishes the interrupted delivery
    // with its single commit and no manual step.
    writeFileSync(lock, record.checkout.token);
    const resumed = await deliver(req);
    expect(resumed).toMatchObject({ kind: 'applied' });
    expect(sh(repo, 'log', '--format=%s', '-2').split('\n')).toHaveLength(2);
    expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(base);
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe((resumed as { commit: string }).commit);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('AM notes.md');
    expect(sh(repo, 'rev-parse', ':notes.md')).toBe(staged);
    expect(readFileSync(join(repo, 'notes.md'), 'utf8')).toBe('mine\nmore\n');
    expect(existsSync(journal)).toBe(false);
    expect(existsSync(lock)).toBe(false);
    expect(readdirSync(gitDir).filter((name) => name.endsWith('.index'))).toEqual([]);
  });
});

describe('resolver worktree', () => {
  it('prepares the current working tree with conflict markers and commits the resolution', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'app.ts'), 'one\nmine\nthree\n');
    writeFileSync(join(repo, 'notes.md'), 'notes\n');
    const worktree = join(repo, '..', 'resolve');
    const prepared = await prepareResolve({
      repository: repo,
      worktree,
      changes: [change],
      include: ['plans/'],
      baseRef: 'refs/aip/run000000003/resolve-base',
    });
    expect(prepared.conflicts).toEqual(['app.ts']);
    expect(sh(repo, 'rev-parse', 'refs/aip/run000000003/resolve-base')).toBe(prepared.base);
    expect(readFileSync(join(worktree, 'notes.md'), 'utf8')).toBe('notes\n');
    expect(readFileSync(join(worktree, 'plans', 'plan.md'), 'utf8')).toBe('plan\n');
    expect(filesWithMarkers(worktree, ['app.ts', 'notes.md'])).toEqual(['app.ts']);
    writeFileSync(join(worktree, 'app.ts'), 'one\nmine and TWO\nthree\n');
    expect(filesWithMarkers(worktree, ['app.ts'])).toEqual([]);
    const resolved = await commitResolve(worktree, prepared.base, ['plans/']);
    expect(sh(repo, 'diff', '--name-only', prepared.base, resolved)).toBe('app.ts');
    const again = await prepareResolve({
      repository: repo,
      worktree,
      changes: [change],
      include: [],
      baseRef: 'refs/aip/run000000003/resolve-base',
    });
    expect(again.conflicts).toEqual(['app.ts']);
    expect(sh(repo, 'status', '--porcelain')).toBe('M app.ts\n?? notes.md');
  });
});

describe('several groups', () => {
  it('delivers every group in order', async () => {
    const { repo, changes } = await setupGroups();
    const result = await deliver({ ...request(repo, changes[0]!), changes });
    expect(result).toMatchObject({ kind: 'applied', conflicts: [] });
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\nfour\n');
    expect(readFileSync(join(repo, 'other.ts'), 'utf8')).toBe('other b\n');
    expect(readFileSync(join(repo, 'added.ts'), 'utf8')).toBe('added by b\n');
  });

  it('keeps the later groups when the first one conflicts with the user, when forced', async () => {
    const { repo, changes } = await setupGroups();
    writeFileSync(join(repo, 'app.ts'), 'one\nmine\nthree\n');
    const result = await deliver({ ...request(repo, changes[0]!), changes, force: true });
    expect(result).toMatchObject({ kind: 'applied', conflicts: ['app.ts'] });
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toContain('<<<<<<<');
    expect(readFileSync(join(repo, 'other.ts'), 'utf8')).toBe('other b\n');
    expect(readFileSync(join(repo, 'added.ts'), 'utf8')).toBe('added by b\n');
  });

  it('gives the resolver the changes of every group, not only up to the first conflict', async () => {
    const { repo, changes } = await setupGroups();
    writeFileSync(join(repo, 'app.ts'), 'one\nmine\nthree\n');
    const worktree = join(repo, '..', 'resolve');
    const prepared = await prepareResolve({
      repository: repo,
      worktree,
      changes,
      include: [],
      baseRef: 'refs/aip/run000000003/resolve-base',
    });
    expect(prepared.conflicts).toEqual(['app.ts']);
    expect(readFileSync(join(worktree, 'other.ts'), 'utf8')).toBe('other b\n');
    expect(readFileSync(join(worktree, 'added.ts'), 'utf8')).toBe('added by b\n');
    expect(filesWithMarkers(worktree, ['app.ts'])).toEqual(['app.ts']);
  });

  it('refuses a group that depends on a group left out, names it and changes nothing', async () => {
    // `c` changes the line `four` that only the left-out group `b` adds.
    const { repo, changes } = await setupGroups([
      ['c', (tree) => writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\nFOUR\n')],
    ]);
    const [a, , c] = changes;
    writeFileSync(join(repo, 'notes.md'), 'notes\n');
    const before = sh(repo, 'status', '--porcelain');
    for (const force of [false, true]) {
      await expect(deliver({ ...request(repo, a!), changes: [a!, c!], force })).rejects.toThrow(
        'the changes of group c do not apply on top of the groups before it',
      );
    }
    await expect(
      prepareResolve({
        repository: repo,
        worktree: join(repo, '..', 'resolve'),
        changes: [a!, c!],
        include: [],
        baseRef: 'refs/aip/run000000003/resolve-base',
      }),
    ).rejects.toThrow('group c');
    expect(sh(repo, 'status', '--porcelain')).toBe(before);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\ntwo\nthree\n');
  });

  it('delivers three groups merged one after the other', async () => {
    const { repo, changes } = await setupGroups([
      ['c', (tree) => writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\nFOUR\n')],
    ]);
    const result = await deliver({ ...request(repo, changes[0]!), changes });
    expect(result).toMatchObject({ kind: 'applied', conflicts: [] });
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\nTWO\nthree\nFOUR\n');
    expect(readFileSync(join(repo, 'added.ts'), 'utf8')).toBe('added by b\n');
  });
});

describe('diff statistics', () => {
  it('counts added and removed lines per file, binary files and renames', async () => {
    const { repo, change } = await setup((tree) => {
      writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\nfour\n');
      writeFileSync(join(tree, 'logo.bin'), Buffer.from([0, 9, 9]));
      execFileSync('git', ['mv', 'old.ts', 'renamed.ts'], { cwd: tree });
    });
    expect(await diffStat(repo, change.from, change.to)).toEqual({
      files: [
        { path: 'app.ts', added: 2, removed: 1 },
        { path: 'logo.bin', added: null, removed: null },
        { path: 'renamed.ts', added: 0, removed: 0, previousPath: 'old.ts' },
      ],
      added: 2,
      removed: 1,
    });
  });
});

describe('file diff and range patch', () => {
  const numbered = (change?: number) =>
    Array.from({ length: 40 }, (_, i) => (i + 1 === change ? `changed ${i + 1}` : `line ${i + 1}`))
      .join('\n')
      .concat('\n');

  async function twoCommits(
    before: Record<string, string | Buffer>,
    after: Record<string, string | Buffer>,
    rename?: [string, string],
  ): Promise<{ repo: string; from: string; to: string }> {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'aip-diff-test-')));
    sh(repo, 'init', '-q', '-b', 'main');
    sh(repo, 'config', 'user.name', 'Test');
    sh(repo, 'config', 'user.email', 'test@example.com');
    for (const [name, data] of Object.entries(before)) writeFileSync(join(repo, name), data);
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'one');
    const from = sh(repo, 'rev-parse', 'HEAD');
    if (rename) sh(repo, 'mv', rename[0], rename[1]);
    for (const [name, data] of Object.entries(after)) writeFileSync(join(repo, name), data);
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'two');
    return { repo, from, to: sh(repo, 'rev-parse', 'HEAD') };
  }

  it('shows five lines of context around a change, without file headers', async () => {
    const { repo, from, to } = await twoCommits({ 'a.ts': numbered() }, { 'a.ts': numbered(20) });
    const diff = await fileDiff(repo, from, to, ['a.ts'], { context: 5, maxLines: 2000 });
    expect(diff.lines[0]).toMatch(/^@@ -15,11 \+15,11 @@/);
    expect(diff.lines).toContain('-line 20');
    expect(diff.lines).toContain('+changed 20');
    expect(diff.lines.some((line) => line.startsWith('diff --git'))).toBe(false);
    expect(diff.truncated).toBe(false);
    expect(diff.totalLines).toBe(diff.lines.length);
  });

  it('gives one hunk for a rename with an edit', async () => {
    const { repo, from, to } = await twoCommits(
      { 'old.ts': numbered() },
      { 'new.ts': numbered(20) },
      ['old.ts', 'new.ts'],
    );
    const diff = await fileDiff(repo, from, to, ['old.ts', 'new.ts'], {
      context: 5,
      maxLines: 2000,
    });
    expect(diff.lines.filter((line) => line.startsWith('@@'))).toHaveLength(1);
  });

  it('truncates past the line limit', async () => {
    const { repo, from, to } = await twoCommits({ 'a.ts': numbered() }, { 'a.ts': numbered(20) });
    const diff = await fileDiff(repo, from, to, ['a.ts'], { context: 5, maxLines: 4 });
    expect(diff.lines).toHaveLength(4);
    expect(diff.truncated).toBe(true);
    expect(diff.totalLines).toBeGreaterThan(4);
  });

  it('builds a patch that applies on the base and keeps binary and Latin-1 bytes', async () => {
    const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    const binary = Buffer.from([0, 1, 2, 255, 254]);
    const { repo, from, to } = await twoCommits(
      { 'a.txt': 'x\n' },
      { 'latin.txt': latin, 'logo.bin': binary },
    );
    const patch = await rangePatch(repo, from, to);
    const clone = realpathSync(mkdtempSync(join(tmpdir(), 'aip-diff-clone-')));
    sh(clone, 'init', '-q', '-b', 'main');
    sh(clone, 'config', 'user.name', 'Test');
    sh(clone, 'config', 'user.email', 'test@example.com');
    writeFileSync(join(clone, 'a.txt'), 'x\n');
    sh(clone, 'add', '-A');
    sh(clone, 'commit', '-q', '-m', 'base');
    const file = join(clone, '..', `${Date.now()}.patch`);
    writeFileSync(file, patch);
    sh(clone, 'apply', '--check', file);
    sh(clone, 'apply', file);
    expect(readFileSync(join(clone, 'latin.txt')).equals(latin)).toBe(true);
    expect(readFileSync(join(clone, 'logo.bin')).equals(binary)).toBe(true);
  });
});

describe('the author of a delivery commit (server mode)', () => {
  const alice = { name: 'Alice', email: 'alice@corp.com' };
  const people = (repo: string, ref: string) =>
    sh(repo, 'log', '-1', '--format=%an <%ae>|%cn <%ce>', ref);

  it('commit mode: the author is the identity, the committer stays the git identity', async () => {
    const { repo, change } = await setup(editApp);
    const outcome = await deliver(
      request(repo, change, { mode: 'commit', identity: { author: alice } }),
    );
    expect(outcome).toMatchObject({ kind: 'applied', commit: expect.any(String) });
    expect(people(repo, 'HEAD')).toBe('Alice <alice@corp.com>|Test <test@example.com>');
    expect(sh(repo, 'log', '-1', '--format=%s')).toBe('feat: from aip');
  });

  it('commit mode: a run without an author takes both from the git identity', async () => {
    const { repo, change } = await setup(editApp);
    await deliver(request(repo, change, { mode: 'commit', identity: { author: null } }));
    expect(people(repo, 'HEAD')).toBe('Test <test@example.com>|Test <test@example.com>');
  });

  it('branch mode: one commit of the run on the base, by the author, the committer unchanged', async () => {
    const { repo, change } = await setup(editApp);
    const base = sh(repo, 'rev-parse', 'HEAD');
    const outcome = await deliver(
      request(repo, change, {
        mode: 'branch',
        identity: { author: alice },
        base,
        message: 'feat: from aip\n\nCo-Authored-By: aip <aip@corp.com>',
      }),
    );
    expect(outcome).toMatchObject({
      kind: 'applied',
      commit: sh(repo, 'rev-parse', 'aip/run000000003'),
    });
    expect(people(repo, 'aip/run000000003')).toBe('Alice <alice@corp.com>|Test <test@example.com>');
    expect(sh(repo, 'rev-list', '--count', `${base}..aip/run000000003`)).toBe('1');
    expect(sh(repo, 'rev-parse', 'aip/run000000003^')).toBe(base);
    expect(sh(repo, 'rev-parse', 'aip/run000000003^{tree}')).toBe(
      sh(repo, 'rev-parse', `${RUN}^{tree}`),
    );
    expect(sh(repo, 'log', '-1', '--format=%B', 'aip/run000000003')).toContain(
      'Co-Authored-By: aip <aip@corp.com>',
    );
    expect(sh(repo, 'status', '--porcelain')).toBe('');
  });

  it('local mode: nothing changes, the branch is the ref of the run and the commit is by the git identity', async () => {
    const { repo, change } = await setup(editApp);
    await deliver(request(repo, change, { mode: 'branch' }));
    expect(sh(repo, 'rev-parse', 'aip/run000000003')).toBe(sh(repo, 'rev-parse', RUN));
    const second = await setup(editApp);
    await deliver(request(second.repo, second.change, { mode: 'commit' }));
    expect(people(second.repo, 'HEAD')).toBe('Test <test@example.com>|Test <test@example.com>');
  });
});
