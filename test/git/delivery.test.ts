import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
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
        const clear = await originalRecord(...args);
        return async () => {
          committed();
          await finishCleanup;
          if (!live) throw new Error('interrupted before journal cleanup');
          await clear();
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
      const clear = await original(...args);
      return async () => {
        reached();
        await release;
        await clear();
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
      await expect(deliverToTarget(next)).rejects.toThrow('next delivery interrupted');
    } finally {
      interrupted.mockRestore();
    }
    expect(existsSync(path)).toBe(true);
    expect(await deliverToTarget(next)).toMatchObject({ kind: 'applied' });
    expect(existsSync(path)).toBe(false);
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
      const before = sh(repo, 'status', '--porcelain');
      const indexBefore = sh(repo, 'write-tree');
      const result = await deliverToTarget(req);
      if (state === 'staged' || state === 'conflict' || state === 'deleted') {
        expect(result).toMatchObject({ kind: 'refused' });
        expect(sh(repo, 'rev-parse', 'HEAD')).toBe(base);
        expect(sh(repo, 'status', '--porcelain')).toBe(before);
        expect(sh(repo, 'write-tree')).toBe(indexBefore);
        expect(sh(repo, 'for-each-ref', `${RUN.slice(0, -3)}deliveries/`)).toBe('');
        if (state === 'staged') {
          expect(result).toMatchObject({ reason: expect.stringContaining('staged') });
          sh(repo, 'reset', '-q', 'HEAD', '--', 'other.ts');
        } else {
          expect(result).toMatchObject({ files: ['app.ts'], conflict: true });
          if (state === 'deleted') expect(existsSync(join(repo, 'app.ts'))).toBe(false);
          else expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('private conflict\n');
          writeFileSync(join(repo, 'app.ts'), 'one\ntwo\nthree\n');
        }
      }
      const applied = await deliverToTarget(req);
      expect(applied).toMatchObject({ kind: 'applied', commit: expect.any(String) });
      expect(await deliverToTarget(req)).toEqual(applied);
      expect(sh(repo, 'rev-parse', 'HEAD^')).toBe(base);
      expect(sh(repo, 'diff', '--cached')).toBe('');
      expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toContain('TWO');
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

  it('leaves ignored include paths uncommitted and lists files committed with user edits', async () => {
    const editBoth = (tree: string) => {
      writeFileSync(join(tree, 'app.ts'), 'one\nTWO\nthree\n');
      writeFileSync(join(tree, 'plans', 'plan.md'), 'plan 2\n');
      writeFileSync(join(tree, 'plans', 'tasks.md'), 'tasks\n');
    };
    const { repo, change } = await setup(editBoth, ['plans/']);
    writeFileSync(join(repo, 'app.ts'), 'one\ntwo\nthree\nmine\n');
    const outcome = await deliver(request(repo, change, { mode: 'commit', include: ['plans/'] }));
    expect(outcome).toMatchObject({
      kind: 'applied',
      files: ['app.ts', 'plans/plan.md', 'plans/tasks.md'],
      userEdits: ['app.ts'],
    });
    expect(sh(repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('app.ts');
    expect(sh(repo, 'show', 'HEAD:app.ts')).toBe('one\nTWO\nthree\nmine');
    expect(readFileSync(join(repo, 'plans', 'plan.md'), 'utf8')).toBe('plan 2\n');
    expect(readFileSync(join(repo, 'plans', 'tasks.md'), 'utf8')).toBe('tasks\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('');
  });

  it('refuses commit mode when the index has staged changes', async () => {
    const { repo, change } = await setup(editApp);
    writeFileSync(join(repo, 'notes.md'), 'mine\n');
    sh(repo, 'add', 'notes.md');
    expect(await deliver(request(repo, change, { mode: 'commit' }))).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('staged'),
    });
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('one\ntwo\nthree\n');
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
