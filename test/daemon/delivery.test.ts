import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import * as runner from '../../src/platform/git/runner.ts';
import * as checkedOut from '../../src/platform/git/target/checked-out.ts';
import * as recovery from '../../src/platform/git/target/recovery.ts';

import { databasePath } from '../../src/platform/paths/index.ts';
import type { ApplyResult, RunCreated } from '../../src/presentation/ipc/contract/index.ts';
import { openStorage } from '../feature/storage.ts';

import { POLL_MS, CODE_ONLY_CONFIG, git, harness, startRun, type Harness } from './harness.ts';

let current: Harness | null = null;

afterEach(async () => {
  await current?.close();
  current = null;
});

async function start(extra = '  delivery: { auto: false }\n'): Promise<Harness> {
  current = await harness(`${CODE_ONLY_CONFIG}${extra}`);
  return current;
}

async function finishedRun(
  h: Harness,
  groups = [{ title: 'Login', task: 'login' }],
): Promise<string> {
  const { runId } = (await startRun(h, {
    repository: h.repo,
    pipeline: 'feature',
    groups,
  })) as RunCreated;
  await h.waitFor(runId, (view) => view.finished);
  return runId;
}

const WRITE_LIB = { code: [{ write: { 'lib.ts': 'export const value = 2;\n' } }] };

describe('delivery through the daemon', () => {
  it('retires a committed journal on retry before normal ref cleanup and the next delivery', async () => {
    const h = await start('  delivery: { mode: commit, auto: true, keep: false }\n');
    h.script(WRITE_LIB);
    const branch = git(h.repo, 'branch', '--show-current');
    writeFileSync(join(h.repo, 'private.txt'), 'initial staging\n');
    git(h.repo, 'add', 'private.txt');
    // Staged content differs from HEAD while the working file equals HEAD: the automatic
    // delivery refuses, and the base snapshot of the run stays clean.
    writeFileSync(join(h.repo, 'lib.ts'), 'staged run file\n');
    git(h.repo, 'add', 'lib.ts');
    writeFileSync(join(h.repo, 'lib.ts'), 'export const value = 1;\n');
    const { runId } = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Login', task: 'login' }],
      deliveryBranch: { name: branch, strategy: 'existing' },
    })) as RunCreated;
    await h.waitFor(runId, (view) => view.deliveryStage?.status === 'apply_failed');
    git(h.repo, 'reset', '-q', 'HEAD', '--', 'lib.ts');
    const original = recovery.recordCheckout;
    const spy = vi.spyOn(recovery, 'recordCheckout').mockImplementation(async (...args) => {
      const record = await original(...args);
      return {
        clear: async () => {
          throw new Error('interrupted after ref commit before journal cleanup');
        },
        recordInstalled: () => record.recordInstalled(),
      };
    });
    try {
      await h.call('apply', { runId });
    } finally {
      spy.mockRestore();
    }
    const path = join(h.repo, '.git', 'aip-target-delivery.json');
    expect(existsSync(path)).toBe(true);
    const commit = git(h.repo, 'rev-parse', 'HEAD');
    expect(git(h.repo, 'for-each-ref', `refs/aip/${runId}/deliveries/`)).not.toBe('');
    const other = join(h.repo, '..', 'other-checkout');
    git(h.repo, 'worktree', 'add', '--force', other, branch);
    writeFileSync(join(other, 'private.txt'), 'private staged elsewhere\n');
    git(other, 'add', 'private.txt');
    const index = git(h.repo, 'write-tree');
    const otherIndex = git(other, 'write-tree');
    await h.restart();
    await h.call('apply', { runId });
    expect((await h.status(runId)).delivery.applied).toBe(1);
    expect(existsSync(path)).toBe(false);
    expect(git(h.repo, 'for-each-ref', `refs/aip/${runId}/`)).toBe('');
    expect(git(h.repo, 'rev-parse', 'HEAD')).toBe(commit);
    expect(git(h.repo, 'write-tree')).toBe(index);
    expect(git(h.repo, 'diff', '--cached', '--name-only')).toBe('private.txt');
    expect(git(other, 'write-tree')).toBe(otherIndex);
    expect(readFileSync(join(other, 'private.txt'), 'utf8')).toBe('private staged elsewhere\n');
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 2;\n');
    // Release the other checkout without changing its index or private files.
    git(other, 'update-ref', '--no-deref', 'HEAD', commit);
    h.script({ code: [{ write: { 'lib.ts': 'export const value = 3;\n' } }] });
    const { runId: next } = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Next', task: 'next' }],
      deliveryBranch: { name: branch, strategy: 'existing' },
    })) as RunCreated;
    await h.waitFor(next, (view) => view.finished);
    await h.waitFor(next, (view) => view.delivery.applied === 1);
    expect(git(h.repo, 'rev-parse', 'HEAD^')).toBe(commit);
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 3;\n');
    expect(git(h.repo, 'diff', '--cached', '--name-only')).toBe('private.txt');
    expect(git(other, 'write-tree')).toBe(otherIndex);
    expect(existsSync(path)).toBe(false);
  });

  it('retries a committed delivery after the target is opened in another worktree', async () => {
    const h = await start('  delivery: { mode: commit, auto: true, keep: true }\n');
    h.script(WRITE_LIB);
    const branch = git(h.repo, 'branch', '--show-current');
    writeFileSync(join(h.repo, 'private.txt'), 'initial staging\n');
    git(h.repo, 'add', 'private.txt');
    writeFileSync(join(h.repo, 'lib.ts'), 'staged run file\n');
    git(h.repo, 'add', 'lib.ts');
    writeFileSync(join(h.repo, 'lib.ts'), 'export const value = 1;\n');
    const { runId } = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Login', task: 'login' }],
      deliveryBranch: { name: branch, strategy: 'existing' },
    })) as RunCreated;
    await h.waitFor(runId, (view) => view.deliveryStage?.status === 'apply_failed');
    git(h.repo, 'reset', '-q', 'HEAD', '--', 'lib.ts');
    const advance = checkedOut.advanceCheckedOut;
    const spy = vi.spyOn(checkedOut, 'advanceCheckedOut').mockImplementation(async (...args) => {
      const result = await advance(...args);
      if (!result) throw new Error('interrupted after ref commit before daemon result');
      return result;
    });
    try {
      await h.call('apply', { runId });
    } finally {
      spy.mockRestore();
    }
    const commit = git(h.repo, 'rev-parse', 'HEAD');
    const other = join(h.repo, '..', 'other-checkout');
    git(h.repo, 'worktree', 'add', '--force', other, branch);
    writeFileSync(join(other, 'private.txt'), 'private staged\n');
    git(other, 'add', 'private.txt');
    const index = git(other, 'write-tree');
    const refs = git(h.repo, 'show-ref');
    await h.restart();
    await h.call('apply', { runId });
    expect((await h.status(runId)).delivery.applied).toBe(1);
    expect(git(h.repo, 'rev-parse', 'HEAD')).toBe(commit);
    expect(git(h.repo, 'show-ref')).toBe(refs);
    expect(git(h.repo, 'diff', '--cached', '--name-only')).toBe('private.txt');
    expect(git(other, 'write-tree')).toBe(index);
    expect(readFileSync(join(other, 'private.txt'), 'utf8')).toBe('private staged\n');
  });

  it.each(['clean', 'unstaged', 'staged', 'conflict', 'deleted'])(
    'automatically delivers to existing=current with %s edits and supports apply after refusal',
    async (state) => {
      const h = await start('  delivery: { mode: commit, auto: true, keep: true }\n');
      h.script(WRITE_LIB);
      const head = git(h.repo, 'rev-parse', 'HEAD');
      const branch = git(h.repo, 'branch', '--show-current');
      if (state === 'unstaged' || state === 'staged') {
        writeFileSync(join(h.repo, 'private.txt'), 'private\n');
        if (state === 'staged') git(h.repo, 'add', 'private.txt');
      }
      const { runId } = (await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        groups: [{ title: 'Login', task: 'login' }],
        deliveryBranch: { name: branch, strategy: 'existing' },
      })) as RunCreated;
      if (state === 'conflict') writeFileSync(join(h.repo, 'lib.ts'), 'private conflict\n');
      if (state === 'deleted') rmSync(join(h.repo, 'lib.ts'));
      if (state === 'conflict' || state === 'deleted') {
        await h.waitFor(runId, (view) => view.deliveryStage?.status === 'apply_failed');
        expect(git(h.repo, 'rev-parse', 'HEAD')).toBe(head);
        expect(git(h.repo, 'diff', '--cached')).toBe('');
        if (state === 'deleted') expect(existsSync(join(h.repo, 'lib.ts'))).toBe(false);
        else expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('private conflict\n');
        writeFileSync(join(h.repo, 'lib.ts'), 'export const value = 1;\n');
        await h.call('apply', { runId });
      }
      await h.waitFor(runId, (view) => view.delivery.applied === 1);
      expect(git(h.repo, 'rev-parse', 'HEAD^')).toBe(head);
      if (state === 'staged') {
        expect(git(h.repo, 'diff', '--cached', '--name-only')).toBe('private.txt');
        expect(git(h.repo, 'diff', '--name-only')).toBe('');
      } else {
        expect(git(h.repo, 'diff', '--cached')).toBe('');
      }
      expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 2;\n');
      if (state === 'unstaged' || state === 'staged')
        expect(readFileSync(join(h.repo, 'private.txt'), 'utf8')).toBe('private\n');
      const commit = git(h.repo, 'rev-parse', 'HEAD');
      await expect(h.call('apply', { runId, groups: ['login'] })).rejects.toThrow(
        'already delivered',
      );
      expect(git(h.repo, 'rev-parse', 'HEAD')).toBe(commit);
    },
  );

  it.each([false, true])(
    'recovers interrupted checkout through apply (staged run file after crash: %s)',
    async (stageAfterCrash) => {
      const h = await start('  delivery: { mode: commit, auto: true, keep: true }\n');
      h.script(WRITE_LIB);
      const head = git(h.repo, 'rev-parse', 'HEAD');
      const branch = git(h.repo, 'branch', '--show-current');
      writeFileSync(join(h.repo, 'private.txt'), 'initial staging\n');
      git(h.repo, 'add', 'private.txt');
      writeFileSync(join(h.repo, 'lib.ts'), 'staged run file\n');
      git(h.repo, 'add', 'lib.ts');
      writeFileSync(join(h.repo, 'lib.ts'), 'export const value = 1;\n');
      const { runId } = (await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        groups: [{ title: 'Login', task: 'login' }],
        deliveryBranch: { name: branch, strategy: 'existing' },
      })) as RunCreated;
      await h.waitFor(runId, (view) => view.deliveryStage?.status === 'apply_failed');
      git(h.repo, 'reset', '-q', 'HEAD', '--', 'lib.ts');
      const original = runner.runGit;
      const spy = vi.spyOn(runner, 'runGit').mockImplementation(async (repo, args, options) => {
        const result = await original(repo, args, options);
        if (repo === h.repo && args[0] === 'read-tree' && args[1] === '-m' && args[2] === '-u')
          throw new Error('simulated daemon interruption after checkout, before ref commit');
        return result;
      });
      try {
        // The engine records the effect error; the Git child aborts its prepared transaction.
        await h.call('apply', { runId });
      } finally {
        spy.mockRestore();
      }
      expect(git(h.repo, 'rev-parse', 'HEAD')).toBe(head);
      // The checkout wrote a temporary index, never the user's one: the interrupted delivery
      // staged nothing, so only private.txt stays staged with its run file untouched.
      expect(git(h.repo, 'diff', '--cached', '--name-only')).toBe('private.txt');
      expect(git(h.repo, 'rev-parse', ':lib.ts')).toBe(git(h.repo, 'rev-parse', 'HEAD:lib.ts'));
      expect(git(h.repo, 'for-each-ref', `refs/aip/${runId}/deliveries/`)).toBe('');
      expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 2;\n');
      await h.restart();
      if (!stageAfterCrash) {
        const path = join(h.repo, '.git', 'aip-target-delivery.json');
        const journal = readFileSync(path, 'utf8');
        const refs = git(h.repo, 'show-ref', '--heads');
        const index = git(h.repo, 'write-tree');
        const { runId: otherRun } = (await startRun(h, {
          repository: h.repo,
          pipeline: 'feature',
          groups: [{ title: 'Other', task: 'other' }],
          deliveryBranch: { name: branch, strategy: 'existing' },
        })) as RunCreated;
        await h.waitFor(otherRun, (view) => view.finished);
        const otherApplied = (await h.call('apply', { runId: otherRun })) as ApplyResult;
        expect(otherApplied.groups[0]?.delivery.state).toBe('apply_failed');
        if (otherApplied.groups[0]?.delivery.state === 'apply_failed')
          expect(otherApplied.groups[0].delivery.reason).toContain('retry that exact delivery');
        expect(readFileSync(path, 'utf8')).toBe(journal);
        expect(git(h.repo, 'show-ref', '--heads')).toBe(refs);
        expect(git(h.repo, 'write-tree')).toBe(index);
        expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 2;\n');
      }
      if (stageAfterCrash) {
        writeFileSync(join(h.repo, 'lib.ts'), 'staged after crash\n');
        git(h.repo, 'add', 'lib.ts');
        const index = git(h.repo, 'write-tree');
        const failed = (await h.call('apply', { runId })) as ApplyResult;
        expect(failed.groups[0]?.delivery.reason).toContain(
          'your own content in the files of the run',
        );
        expect(git(h.repo, 'write-tree')).toBe(index);
        expect(git(h.repo, 'rev-parse', 'HEAD')).toBe(head);
        // Taking the staging back lets the recovery put the paths to the parent and deliver anew.
        git(h.repo, 'reset', '-q', 'HEAD', '--', 'lib.ts');
        git(h.repo, 'checkout', '--', 'lib.ts');
      }
      writeFileSync(join(h.repo, 'private.txt'), 'private after interruption\n');
      await h.call('apply', { runId });
      expect((await h.status(runId)).delivery.applied).toBe(1);
      expect(git(h.repo, 'rev-parse', 'HEAD^')).toBe(head);
      expect(git(h.repo, 'diff', '--cached', '--name-only')).toBe('private.txt');
      expect(readFileSync(join(h.repo, 'private.txt'), 'utf8')).toBe(
        'private after interruption\n',
      );
      const commit = git(h.repo, 'rev-parse', 'HEAD');
      await expect(h.call('apply', { runId, groups: ['login'] })).rejects.toThrow(
        'already delivered',
      );
      expect(git(h.repo, 'rev-parse', 'HEAD')).toBe(commit);
    },
  );

  it('rejects an invalid target before a direct run starts', async () => {
    const h = await start('  delivery: { mode: commit, auto: true }\n');
    expect(() =>
      execFileSync('git', ['check-ref-format', '--branch', 'a..b'], {
        cwd: h.repo,
        stdio: 'ignore',
      }),
    ).toThrow();
    await expect(
      startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        groups: [{ title: 'Invalid', task: 'invalid' }],
        deliveryBranch: { name: '@', strategy: 'create' },
      }),
    ).rejects.toThrow();
    expect(git(h.repo, 'for-each-ref', '--format=%(refname)', 'refs/aip/')).toBe('');
  });

  it('delivers into the working tree, cleans up and leaves no branches or commits', async () => {
    const h = await start();
    h.script(WRITE_LIB);
    const runId = await finishedRun(h);
    const head = git(h.repo, 'rev-parse', 'HEAD');
    const result = (await h.call('apply', { runId })) as ApplyResult;
    expect(result.groups).toEqual([
      {
        slug: 'login',
        delivery: {
          state: 'applied',
          reason: null,
          files: ['lib.ts'],
          conflicts: [],
          userEdits: [],
          manual: false,
          finishedAt: expect.any(Number),
        },
      },
    ]);
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 2;\n');
    expect(git(h.repo, 'status', '--porcelain')).toBe('M lib.ts');
    expect(git(h.repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(h.repo, 'branch', '--list', 'aip/*')).toBe('');
    expect(git(h.repo, 'for-each-ref', 'refs/aip/')).toBe('');
    expect((await h.status(runId)).delivery).toMatchObject({ applied: 1, merged: 1 });
    await expect(h.call('apply', { runId, groups: ['login'] })).rejects.toThrow(
      'already delivered',
    );
  });

  it('refuses when the user edits the same file and applies with markers when forced', async () => {
    const h = await start();
    h.script(WRITE_LIB);
    const runId = await finishedRun(h);
    writeFileSync(join(h.repo, 'lib.ts'), 'export const value = 9;\n');
    expect((await h.status(runId)).delivery.finishedAt).toBeNull();
    const refused = (await h.call('apply', { runId })) as ApplyResult;
    expect(refused.pending).toBe(false);
    expect(refused.groups[0]?.delivery).toMatchObject({ state: 'apply_failed', files: ['lib.ts'] });
    const first = refused.groups[0]!.delivery.finishedAt!;
    expect(typeof first).toBe('number');
    expect((await h.status(runId)).delivery.finishedAt).toBe(first);
    // the second delivery must carry a later time stamp (milliseconds)
    await new Promise((resolve) => setTimeout(resolve, 5));
    const again = (await h.call('apply', { runId })) as ApplyResult;
    expect(again.groups[0]?.delivery.reason).toBe(refused.groups[0]?.delivery.reason);
    expect(again.groups[0]!.delivery.finishedAt!).toBeGreaterThan(first);
    expect((await h.status(runId)).delivery.finishedAt).toBe(again.groups[0]!.delivery.finishedAt);
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 9;\n');
    const forced = (await h.call('apply', { runId, force: true })) as ApplyResult;
    expect(forced.groups[0]?.delivery).toMatchObject({ state: 'applied', conflicts: ['lib.ts'] });
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toContain('<<<<<<<');
  });

  it('marks a run with a refused delivery as delivered by hand and cleans up', async () => {
    const h = await start();
    h.script(WRITE_LIB);
    const runId = await finishedRun(h);
    writeFileSync(join(h.repo, 'lib.ts'), 'export const value = 9;\n');
    await h.call('apply', { runId });
    expect((await h.status(runId)).deliveryStage).toMatchObject({ status: 'apply_failed' });
    const result = (await h.call('run_mark_delivered', { runId })) as ApplyResult;
    expect(result.pending).toBe(false);
    expect(result.groups).toEqual([
      {
        slug: 'login',
        delivery: {
          state: 'applied',
          reason: null,
          files: [],
          conflicts: [],
          userEdits: [],
          manual: true,
          finishedAt: expect.any(Number),
          history: [{ kind: 'apply_conflict', at: expect.any(Number), files: ['lib.ts'] }],
        },
      },
    ]);
    const view = await h.status(runId);
    expect(view.deliveryStage).toEqual({ status: 'applied', manual: true });
    expect(view.delivery).toMatchObject({ applied: 1, merged: 1, failed: 0 });
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 9;\n');
    expect(git(h.repo, 'branch', '--list', 'aip/*')).toBe('');
    expect(git(h.repo, 'for-each-ref', 'refs/aip/')).toBe('');
    await expect(h.call('run_mark_delivered', { runId })).rejects.toThrow('nothing to mark');
    await expect(h.call('run_mark_delivered', { runId, groups: ['login'] })).rejects.toThrow(
      'already delivered',
    );
  });

  it('keeps the result of a manually delivered run with delivery.keep', async () => {
    const h = await start('  delivery: { auto: false, keep: true }\n');
    h.script(WRITE_LIB);
    const runId = await finishedRun(h);
    await h.call('run_mark_delivered', { runId, groups: ['login'] });
    expect(git(h.repo, 'for-each-ref', 'refs/aip/')).toContain(`refs/aip/${runId}/`);
    expect((await h.status(runId)).deliveryStage).toEqual({ status: 'applied', manual: true });
  });

  it('refuses to mark an unknown run', async () => {
    const h = await start();
    await expect(h.call('run_mark_delivered', { runId: 'nope' })).rejects.toThrow();
  });

  it('commits only the run file while the user has staged work and a compensating revert', async () => {
    const h = await start('  delivery: { mode: commit, auto: true, keep: true }\n');
    h.script(WRITE_LIB);
    // The incident: a foreign file is staged with user work, while its working copy is back at
    // HEAD, so the index holds a staged entry and the tree as a whole is clean.
    writeFileSync(join(h.repo, 'private.txt'), 'staged private\n');
    git(h.repo, 'add', 'private.txt');
    writeFileSync(join(h.repo, 'private.txt'), 'private\n');
    const staged = git(h.repo, 'rev-parse', ':private.txt');
    expect(git(h.repo, 'diff', '--cached', '--name-only')).toBe('private.txt');
    expect(git(h.repo, 'diff', '--name-only')).toBe('private.txt');
    const { runId } = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Login', task: 'login' }],
    })) as RunCreated;
    await h.waitFor(runId, (view) => view.delivery.applied === 1);
    expect(git(h.repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('lib.ts');
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 2;\n');
    // The user's index keeps both entries: the staged private.txt entry and its unstaged revert.
    expect(git(h.repo, 'rev-parse', ':private.txt')).toBe(staged);
    expect(git(h.repo, 'diff', '--cached', '--name-only')).toBe('private.txt');
    expect(git(h.repo, 'diff', '--name-only')).toBe('private.txt');
    expect(readFileSync(join(h.repo, 'private.txt'), 'utf8')).toBe('private\n');
    expect(git(h.repo, 'diff', '--cached', '--', 'lib.ts')).toBe('');
  });

  it('commits with a message written by the message specialist', async () => {
    const h = await start(
      '  delivery: { mode: commit, auto: false, message_specialist: reviewer }\n',
    );
    h.script({ ...WRITE_LIB, message: [{ summary: 'feat: login\n\nadded login' }] });
    const runId = await finishedRun(h);
    const result = (await h.call('apply', { runId })) as ApplyResult;
    expect(result.pending).toBe(true);
    await h.waitFor(runId, (view) => view.delivery.applied === 1);
    expect(git(h.repo, 'log', '-1', '--format=%B')).toBe('feat: login\n\nadded login');
    expect(git(h.repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('lib.ts');
  });

  it('commits with the text answer of the message specialist that sent no report', async () => {
    const h = await start(
      '  delivery: { mode: commit, auto: false, message_specialist: reviewer }\n',
    );
    h.script({ ...WRITE_LIB, message: [{ noReport: true, reply: 'fix: login\n' }] });
    const runId = await finishedRun(h);
    await h.call('apply', { runId });
    await h.waitFor(runId, (view) => view.delivery.applied === 1);
    expect(git(h.repo, 'log', '-1', '--format=%B')).toBe('fix: login');
    const message = (await h.call('group', { runId, group: '_message' })) as {
      attempts: { status: string; summary: string | null; reportSource?: string }[];
    };
    expect(message.attempts).toEqual([
      expect.objectContaining({ status: 'finished', summary: 'fix: login', reportSource: 'reply' }),
    ]);
  });

  it('delivers a run with autoDeliver true although delivery.auto is off', async () => {
    const h = await start();
    h.script(WRITE_LIB);
    const { runId } = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Login', task: 'login' }],
      autoDeliver: true,
    })) as RunCreated;
    expect((await h.status(runId)).autoDeliver).toBe(true);
    await h.waitFor(runId, (view) => view.groups.every((group) => group.delivery === 'applied'));
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 2;\n');
  });

  it('leaves a run with autoDeliver false for apply although delivery.auto is on', async () => {
    const h = await start('  delivery: { auto: true }\n');
    h.script(WRITE_LIB);
    const { runId } = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Login', task: 'login' }],
      autoDeliver: false,
    })) as RunCreated;
    const view = await h.waitFor(runId, (run) => run.finished);
    expect(view.autoDeliver).toBe(false);
    expect(view.groups.map((group) => group.delivery)).toEqual(['pending']);
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 1;\n');
  });

  it('cancels the auto delivery of a running run, survives a restart and leaves apply', async () => {
    const h = await start('  delivery: { auto: true }\n');
    h.script({
      code: [{ waitFor: h.gate('code'), write: { 'lib.ts': 'export const value = 2;\n' } }],
    });
    const { runId } = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Login', task: 'login' }],
    })) as RunCreated;
    await h.waitFor(runId, (view) => view.groups[0]?.status === 'running');
    const view = (await h.call('run_auto_deliver_cancel', { runId })) as { autoDeliver: boolean };
    expect(view.autoDeliver).toBe(false);
    h.open('code');
    const done = await h.waitFor(runId, (run) => run.finished);
    expect(done.groups.map((group) => group.delivery)).toEqual(['pending']);
    await h.restart();
    expect((await h.status(runId)).autoDeliver).toBe(false);
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 1;\n');
    await expect(h.call('run_auto_deliver_cancel', { runId })).rejects.toThrow();
    await h.call('apply', { runId });
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 2;\n');
  });

  it('refuses to cancel the auto delivery of an unknown run', async () => {
    const h = await start();
    await expect(h.call('run_auto_deliver_cancel', { runId: 'nope' })).rejects.toThrow(
      'unknown run',
    );
  });

  it('delivers automatically with delivery.auto', async () => {
    const h = await start('  delivery: { auto: true, keep: true }\n');
    h.script(WRITE_LIB);
    const runId = await finishedRun(h);
    await h.waitFor(runId, (view) => view.delivery.applied === 1);
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 2;\n');
    expect(git(h.repo, 'for-each-ref', '--format=%(refname)', 'refs/aip/')).toContain(
      `refs/aip/${runId}/run`,
    );
  });

  it('recovers target delivery after restart without a second commit', async () => {
    const h = await start('  delivery: { mode: commit, auto: true, keep: true }\n');
    h.script(WRITE_LIB);
    const { runId } = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Login', task: 'login' }],
      deliveryBranch: { name: 'feature-restart', strategy: 'create' },
    })) as RunCreated;
    await h.waitFor(runId, (view) => view.delivery.applied === 1);
    const commit = git(h.repo, 'rev-parse', 'feature-restart');
    await h.restart(() => {
      const store = openStorage(databasePath(h.state));
      const state = store.runs.loadRun(runId)!;
      state.groups[0]!.delivery.state = 'pending';
      state.run.pendingDelivery = { groups: ['login'], force: false, auto: true };
      store.runs.saveRun(state);
      store.database.close();
    });
    await h.waitFor(runId, (view) => view.delivery.applied === 1 && !view.delivery.inProgress);
    expect(git(h.repo, 'rev-parse', 'feature-restart')).toBe(commit);
    expect(git(h.repo, 'rev-list', '--count', 'HEAD..feature-restart')).toBe('1');
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 1;\n');
  });

  it('retries a failed target together with a newly merged group without touching HEAD', async () => {
    const h = await start('  delivery: { mode: commit, auto: false, keep: true }\n');
    h.script({
      'code@First': [{ write: { 'first.txt': 'first\n' } }],
      'code@Second': [{ write: { 'second.txt': 'second\n' } }],
    });
    const runId = await finishedRun(h, [
      { title: 'First', task: 'first' },
      { title: 'Second', task: 'second' },
    ]);
    const head = git(h.repo, 'rev-parse', 'HEAD');
    git(h.repo, 'branch', 'retry-target');
    await h.restart(() => {
      const store = openStorage(databasePath(h.state));
      const state = store.runs.loadRun(runId)!;
      state.run.config.delivery.auto = true;
      state.run.deliveryBranch = { name: 'retry-target', strategy: 'existing' };
      state.groups[0]!.delivery = Object.assign({}, state.groups[0]!.delivery, {
        state: 'apply_failed' as const,
        reason: 'target unavailable',
        targetAttempt: true,
      });
      store.runs.saveRun(state);
      store.database
        .prepare('UPDATE runs SET delivery_branch_json = ? WHERE id = ?')
        .run(JSON.stringify(state.run.deliveryBranch), runId);
      store.database.close();
    });
    const result = (await h.call('apply', { runId })) as ApplyResult;
    expect(result.groups.map((group) => group.slug)).toEqual(['first', 'second']);
    expect(
      result.groups.map((group) => group.delivery),
      JSON.stringify(result.groups),
    ).toEqual([
      expect.objectContaining({ state: 'applied' }),
      expect.objectContaining({ state: 'applied' }),
    ]);
    expect(result.groups[0]?.delivery.files).toEqual(['first.txt', 'second.txt']);
    expect(git(h.repo, 'rev-parse', 'retry-target')).not.toBe(head);
    expect(git(h.repo, 'rev-parse', 'retry-target^')).toBe(head);
    expect(git(h.repo, 'show', 'retry-target:first.txt')).toBe('first');
    expect(git(h.repo, 'show', 'retry-target:second.txt')).toBe('second');
    expect(git(h.repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(h.repo, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 1;\n');
  });

  it('runs after_delivery once for target delivery and does not recommit on recovery', async () => {
    const h = await start(`  delivery: { mode: commit, auto: true, keep: true }
  actions:
    record: { run: "echo run >> $AIP_REPOSITORY/../target-action-count" }
  stages:
    after_delivery: [record]
`);
    h.script(WRITE_LIB);
    const { runId } = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Login', task: 'login' }],
      deliveryBranch: { name: 'feature-action', strategy: 'create' },
    })) as RunCreated;
    await h.waitFor(
      runId,
      (view) => view.delivery.applied === 1 && view.system[0]?.status === 'done',
    );
    const commit = git(h.repo, 'rev-parse', 'feature-action');
    const count = join(h.repo, '..', 'target-action-count');
    expect(readFileSync(count, 'utf8')).toBe('run\n');
    await h.restart(() => {
      const store = openStorage(databasePath(h.state));
      const state = store.runs.loadRun(runId)!;
      state.groups[0]!.delivery.state = 'pending';
      state.run.pendingDelivery = { groups: ['login'], force: false, auto: true };
      store.runs.saveRun(state);
      store.database.close();
    });
    await h.waitFor(runId, (view) => view.delivery.applied === 1 && !view.delivery.inProgress);
    expect((await h.status(runId)).system[0]?.status).toBe('done');
    expect(readFileSync(count, 'utf8')).toBe('run\n');
    expect(git(h.repo, 'rev-parse', 'feature-action')).toBe(commit);
    expect(git(h.repo, 'rev-list', '--count', 'HEAD..feature-action')).toBe('1');
  });

  it('starts again a delivery cut off by a daemon restart', async () => {
    const h = await start();
    h.script(WRITE_LIB);
    const runId = await finishedRun(h);
    await h.restart(() => {
      // The daemon stopped after it recorded the delivery and before it did the git work.
      const store = openStorage(databasePath(h.state));
      const state = store.runs.loadRun(runId)!;
      state.run.pendingDelivery = { groups: ['login'], force: false, auto: true };
      store.runs.saveRun(state);
      store.database.close();
    });
    const final = await h.waitFor(runId, (view) => view.delivery.applied === 1);
    expect(final.delivery.inProgress).toBe(false);
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 2;\n');
  });

  it('delivers as a visible branch in branch mode', async () => {
    const h = await start('  delivery: { mode: branch, auto: false }\n');
    h.script(WRITE_LIB);
    const runId = await finishedRun(h);
    await h.call('apply', { runId });
    expect(git(h.repo, 'branch', '--list', 'aip/*')).toBe(`aip/${runId}`);
    expect(git(h.repo, 'show', `aip/${runId}:lib.ts`)).toBe('export const value = 2;');
    expect(git(h.repo, 'status', '--porcelain')).toBe('');
  });
});

describe('runs from the working tree', () => {
  async function dirty(h: Harness): Promise<string> {
    writeFileSync(join(h.repo, '.gitignore'), 'openspec/\n');
    git(h.repo, 'add', '.gitignore');
    git(h.repo, 'commit', '-q', '-m', 'ignore openspec');
    writeFileSync(join(h.repo, 'lib.ts'), 'export const value = 5;\n');
    writeFileSync(join(h.repo, 'notes.md'), 'notes\n');
    mkdirSync(join(h.repo, 'openspec'));
    writeFileSync(join(h.repo, 'openspec', 'plan.md'), 'plan\n');
    return git(h.repo, 'rev-parse', 'HEAD');
  }

  it('sees uncommitted work and ignored include paths, and delivers by itself', async () => {
    const h = await start('  workspace: { include: [openspec/] }\n');
    const head = await dirty(h);
    h.script({
      code: [
        {
          read: ['lib.ts', 'notes.md', 'openspec/plan.md'],
          write: { 'feature.ts': 'export const on = true;\n', 'openspec/tasks.md': 'tasks\n' },
        },
      ],
    });
    const created = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Login', task: 'login' }],
    })) as RunCreated;
    expect(created.warnings).toEqual([]);
    await h.waitFor(created.runId, (view) => view.delivery.applied === 1);
    const reads = readFileSync(join(h.fakeState, 'reads.jsonl'), 'utf8').trim().split('\n');
    expect(JSON.parse(reads[0] ?? '{}').contents).toEqual({
      'lib.ts': 'export const value = 5;\n',
      'notes.md': 'notes\n',
      'openspec/plan.md': 'plan\n',
    });
    expect(readFileSync(join(h.repo, 'feature.ts'), 'utf8')).toBe('export const on = true;\n');
    expect(readFileSync(join(h.repo, 'openspec', 'tasks.md'), 'utf8')).toBe('tasks\n');
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 5;\n');
    expect(git(h.repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(h.repo, 'diff', '--cached', '--name-only')).toBe('');
    expect(git(h.repo, 'status', '--porcelain')).toBe('M lib.ts\n?? feature.ts\n?? notes.md');
    for (let tries = 0; tries < 50 && git(h.repo, 'for-each-ref', 'refs/aip/') !== ''; tries += 1)
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    expect(git(h.repo, 'for-each-ref', 'refs/aip/')).toBe('');
  });

  it('warns and leaves uncommitted work out with workspace.base: head', async () => {
    const h = await start('  workspace: { base: head }\n  delivery: { auto: false }\n');
    await dirty(h);
    h.script({ code: [{ read: ['lib.ts', 'notes.md'] }] });
    const created = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Login', task: 'login' }],
    })) as RunCreated;
    expect(created.warnings).toEqual([
      'the repository has uncommitted changes; they are not part of this run',
    ]);
    await h.waitFor(created.runId, (view) => view.finished);
    const reads = readFileSync(join(h.fakeState, 'reads.jsonl'), 'utf8').trim().split('\n');
    expect(JSON.parse(reads[0] ?? '{}').contents).toEqual({
      'lib.ts': 'export const value = 1;\n',
      'notes.md': null,
    });
    expect(existsSync(join(h.repo, 'feature.ts'))).toBe(false);
  });
});

describe('delivery resolver', () => {
  async function conflictingRun(h: Harness, resolve: unknown[]): Promise<string> {
    h.script({
      // the coder goes on once the user's edit below is in the working tree
      code: [{ waitFor: h.gate('code'), write: { 'lib.ts': 'export const value = 2;\n' } }],
      resolve,
    });
    const { runId } = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Login', task: 'login' }],
    })) as RunCreated;
    writeFileSync(join(h.repo, 'lib.ts'), 'export const value = 9;\n');
    h.open('code');
    await h.waitFor(
      runId,
      (view) => view.finished && !view.delivery.inProgress && view.delivery.merged === 1,
      20_000,
    );
    return runId;
  }

  function resolverReads(h: Harness): Record<string, string | null>[] {
    return readFileSync(join(h.fakeState, 'reads.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { step: string; contents: Record<string, string | null> })
      .filter((entry) => entry.step === 'resolve')
      .map((entry) => entry.contents);
  }

  it('lets the resolver settle a conflict with the working tree and delivers by itself', async () => {
    const h = await start('  delivery: { resolver: coder }\n');
    const runId = await conflictingRun(h, [
      { read: ['lib.ts'], write: { 'lib.ts': 'export const value = 7;\n' } },
    ]);
    const [contents] = resolverReads(h);
    expect(contents?.['lib.ts']).toContain('<<<<<<<');
    expect(contents?.['lib.ts']).toContain('export const value = 9;');
    expect(contents?.['lib.ts']).toContain('export const value = 2;');
    expect((await h.status(runId)).delivery).toMatchObject({ applied: 1, failed: 0 });
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 7;\n');
    expect(git(h.repo, 'diff', '--cached', '--name-only')).toBe('');
  });

  it('fails the delivery when conflict markers remain and keeps the working tree', async () => {
    const h = await start('  delivery: { resolver: coder }\n');
    const runId = await conflictingRun(h, [{ summary: 'done' }]);
    const view = await h.group(runId, 'login');
    expect(view.delivery).toMatchObject({
      state: 'apply_failed',
      reason: 'conflict markers remain in: lib.ts',
      files: ['lib.ts'],
    });
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 9;\n');
  });

  it('starts a second round from a fresh snapshot when the tree changed again', async () => {
    const h = await harness(
      `${CODE_ONLY_CONFIG}  delivery: { resolver: coder, resolver_rounds: 2 }\n`,
    );
    current = h;
    const runId = await conflictingRun(h, [
      {
        write: { 'lib.ts': 'export const value = 7;\n' },
        outside: { [join(h.repo, 'lib.ts')]: 'export const value = 10;\n' },
      },
      { read: ['lib.ts'], write: { 'lib.ts': 'export const value = 8;\n' } },
    ]);
    const reads = resolverReads(h);
    expect(reads.at(-1)?.['lib.ts']).toContain('export const value = 10;');
    expect((await h.status(runId)).delivery).toMatchObject({ applied: 1 });
    expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 8;\n');
  });
});

describe('diff statistics', () => {
  it('reports the files and lines of groups and of the run', async () => {
    const h = await start();
    h.script({
      code: [{ write: { 'lib.ts': 'export const value = 2;\n', 'extra.ts': 'a\nb\n' } }],
    });
    const runId = await finishedRun(h);
    // The run view starts with an empty diff while the asynchronous statistics job is pending.
    const view = await h.waitFor(
      runId,
      (run) => run.diff?.files === 2 && run.diff.added === 3 && run.diff.removed === 1,
    );
    expect(view.diff).toEqual({ files: 2, added: 3, removed: 1 });
    expect(view.groups[0]?.diff).toEqual({ files: 2, added: 3, removed: 1 });
    expect(view.title).toBe('login');
    expect((await h.group(runId, 'login')).diff?.files).toEqual([
      { path: 'extra.ts', added: 2, removed: 0 },
      { path: 'lib.ts', added: 1, removed: 1 },
    ]);
  });
});
