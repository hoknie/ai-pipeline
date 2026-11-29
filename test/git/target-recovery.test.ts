import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import * as runner from '../../src/platform/git/runner.ts';
import { recordCheckout, recoverCheckout } from '../../src/platform/git/target/recovery.ts';
import { advanceCheckedOut } from '../../src/platform/git/target/checked-out.ts';
import { terminalFacts } from '../../src/app/improvements/history.ts';
import { transition } from '../../src/feature/runs/machine/index.ts';
import { finish, step, run } from '../feature/runs/helpers.ts';

function add(cwd: string, file: string): void {
  execFileSync('git', ['add', file], { cwd });
}

/**
 * Runs `action` once before the first matching Git call of `repo`, then lets every call through.
 * The delivery paths watch their own two-tree checkout this way, the way a concurrent user lands
 * exactly in the window between the overlap check and the index update.
 */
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

/** Makes the first matching Git call of `repo` fail after it ran, the way a killed daemon does. */
function interrupt(repo: string, match: (args: string[]) => boolean): () => void {
  return watch(repo, match, async (repository, args, options) => {
    await runner.runGit(repository, args, options);
    throw new Error('interrupted delivery');
  });
}

function setup() {
  const repo = mkdtempSync(join(tmpdir(), 'aip-recovery-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  writeFileSync(join(repo, 'file'), 'before\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const tip = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'file'), 'delivered\n');
  git('add', '.');
  const commit = git('commit-tree', git('write-tree'), '-p', tip, '-m', 'delivery');
  git('read-tree', '--reset', '-u', tip);
  return {
    repo,
    git,
    journal: {
      ref: 'refs/heads/main',
      marker: `refs/aip/recovery/deliveries/${'a'.repeat(64)}`,
      tip,
      commit,
    },
  };
}

it('does not promote an index lock install failure into a harness conflict', async () => {
  const { repo, git, journal } = setup();
  const lock = join(repo, '.git', 'index.lock');
  writeFileSync(lock, 'another Git owner');
  const outcome = await advanceCheckedOut(
    repo,
    journal.ref,
    journal.marker,
    journal.tip,
    journal.commit,
  );
  expect(outcome).toEqual({
    kind: 'refused',
    reason: expect.stringContaining('the index is locked'),
    files: [],
  });
  expect(git('rev-parse', 'HEAD')).toBe(journal.tip);
  // The checkout ran into the temporary index: the file holds the delivery, the index does not.
  expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('delivered\n');
  expect(
    JSON.parse(readFileSync(join(repo, '.git', 'aip-target-delivery.json'), 'utf8')).phase,
  ).toBe('prepared');
  // The record proves the checkout: after the lock is released the retry finishes the delivery.
  rmSync(lock);
  expect(await recoverCheckout(repo, journal.ref, journal.marker)).toBeNull();
  expect(git('rev-parse', 'HEAD')).toBe(journal.commit);
  expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('delivered\n');
  for (const id of ['ordinary-one', 'ordinary-two']) {
    const state = run(1, { id });
    state.run.origin = 'ordinary';
    state.run.config.delivery.auto = false;
    for (let index = 0; index < 4; index++) {
      step(state);
      finish(state, 'done');
    }
    transition(
      state,
      { kind: 'merge_finished', group: 'group-1', outcome: { kind: 'merged', commit: 'abc' } },
      3000,
    );
    transition(state, { kind: 'deliver_requested', groups: null, force: false, files: [] }, 3999);
    transition(state, { kind: 'delivery_finished', result: outcome! }, 4000);
    expect(terminalFacts(state)).toEqual([]);
  }
});

it('late owner cleanup neither fails after removal nor deletes a replacement journal', async () => {
  const { repo, journal } = setup();
  const record = await recordCheckout(repo, journal);
  await record.clear();
  await expect(record.clear()).resolves.toBeUndefined();
  const path = join(repo, '.git', 'aip-target-delivery.json');
  const next = { ...journal, marker: `refs/aip/next/deliveries/${'b'.repeat(64)}` };
  const recordNext = await recordCheckout(repo, next);
  const contents = readFileSync(path, 'utf8');
  await record.clear();
  expect(readFileSync(path, 'utf8')).toBe(contents);
  await recordNext.clear();
  expect(existsSync(path)).toBe(false);
});

it('retries when interruption occurred before checkout without changing files or index', async () => {
  const { repo, git, journal } = setup();
  await recordCheckout(repo, journal);
  writeFileSync(join(repo, 'file'), 'private\n');
  const index = git('write-tree');
  expect(await recoverCheckout(repo, journal.ref, journal.marker)).toBeNull();
  expect(git('write-tree')).toBe(index);
  expect(git('rev-parse', 'HEAD')).toBe(journal.tip);
  expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('private\n');
});

it('cleans a journal left after successful ref commit without discarding new staging', async () => {
  const { repo, git, journal } = setup();
  await recordCheckout(repo, journal);
  git('read-tree', '-m', '-u', journal.tip, journal.commit);
  git('update-ref', journal.ref, journal.commit, journal.tip);
  git('update-ref', journal.marker, journal.commit);
  writeFileSync(join(repo, 'file'), 'subsequent staging\n');
  git('add', '.');
  const index = git('write-tree');
  expect(await recoverCheckout(repo, journal.ref, journal.marker)).toBeNull();
  expect(await recoverCheckout(repo, journal.ref, journal.marker)).toBeNull();
  expect(git('write-tree')).toBe(index);
  expect(git('rev-parse', 'HEAD')).toBe(journal.commit);
  expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('subsequent staging\n');
});

it.each(['target', 'checkout', 'selection'])(
  'refuses changed %s after interrupted checkout without mutation',
  async (state) => {
    const { repo, git, journal } = setup();
    await recordCheckout(repo, journal);
    git('read-tree', '-m', '-u', journal.tip, journal.commit);
    if (state === 'target') {
      const concurrent = git(
        'commit-tree',
        git('rev-parse', `${journal.tip}^{tree}`),
        '-p',
        journal.tip,
        '-m',
        'concurrent',
      );
      git('update-ref', journal.ref, concurrent, journal.tip);
    }
    if (state === 'checkout') git('symbolic-ref', 'HEAD', 'refs/heads/other');
    const refs = git('show-ref');
    const index = git('write-tree');
    expect(
      await recoverCheckout(
        repo,
        state === 'selection' ? 'refs/heads/other' : journal.ref,
        journal.marker,
      ),
    ).toContain('interrupted target delivery');
    expect(git('show-ref')).toBe(refs);
    expect(git('write-tree')).toBe(index);
    expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('delivered\n');
  },
);

it.each([false, true])(
  'does not recover another delivery marker (checkout completed: %s)',
  async (checkedOut) => {
    const { repo, git, journal } = setup();
    await recordCheckout(repo, journal);
    if (checkedOut) git('read-tree', '-m', '-u', journal.tip, journal.commit);
    const path = join(repo, '.git', 'aip-target-delivery.json');
    const saved = readFileSync(path, 'utf8');
    const refs = git('show-ref');
    const index = git('write-tree');
    expect(
      await recoverCheckout(repo, journal.ref, `refs/aip/other/deliveries/${'b'.repeat(64)}`),
    ).toContain(journal.marker);
    expect(readFileSync(path, 'utf8')).toBe(saved);
    expect(git('show-ref')).toBe(refs);
    expect(git('write-tree')).toBe(index);
    expect(readFileSync(join(repo, 'file'), 'utf8')).toBe(checkedOut ? 'delivered\n' : 'before\n');
  },
);

it('advances a checked-out branch and keeps unrelated staged changes', async () => {
  const { repo, git, journal } = setup();
  writeFileSync(join(repo, 'private.txt'), 'private\n');
  git('add', 'private.txt');
  const staged = git('rev-parse', ':private.txt');
  expect(
    await advanceCheckedOut(repo, journal.ref, journal.marker, journal.tip, journal.commit),
  ).toBeNull();
  expect(git('rev-parse', 'HEAD')).toBe(journal.commit);
  expect(git('show', '--name-only', '--format=', 'HEAD')).toBe('file');
  expect(git('diff', '--cached', '--name-only')).toBe('private.txt');
  expect(git('rev-parse', ':private.txt')).toBe(staged);
  expect(readFileSync(join(repo, 'private.txt'), 'utf8')).toBe('private\n');
  expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('delivered\n');
});

it.each(['staged', 'unstaged'])(
  'refuses an advance when a delivered file has %s changes',
  async (state) => {
    const { repo, git, journal } = setup();
    writeFileSync(join(repo, 'file'), 'mine\n');
    if (state === 'staged') git('add', 'file');
    const index = git('write-tree');
    const refs = git('show-ref', '--heads');
    const outcome = await advanceCheckedOut(
      repo,
      journal.ref,
      journal.marker,
      journal.tip,
      journal.commit,
    );
    expect(outcome).toMatchObject({ kind: 'refused', files: ['file'], conflict: true });
    expect(git('rev-parse', 'HEAD')).toBe(journal.tip);
    expect(git('write-tree')).toBe(index);
    expect(git('show-ref', '--heads')).toBe(refs);
    expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('mine\n');
  },
);

it('names the old side of a rename when the run renames a file with local edits', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'aip-recovery-rename-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  writeFileSync(join(repo, 'old.ts'), 'before\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const tip = git('rev-parse', 'HEAD');
  git('mv', 'old.ts', 'new.ts');
  const commit = git('commit-tree', git('write-tree'), '-p', tip, '-m', 'delivery');
  git('read-tree', '--reset', '-u', tip);
  writeFileSync(join(repo, 'old.ts'), 'private\n');
  const index = git('write-tree');
  const refs = git('show-ref', '--heads');
  const marker = `refs/aip/recovery/deliveries/${'c'.repeat(64)}`;
  const outcome = await advanceCheckedOut(repo, 'refs/heads/main', marker, tip, commit);
  expect(outcome).toMatchObject({ kind: 'refused', files: ['old.ts'], conflict: true });
  expect(git('rev-parse', 'HEAD')).toBe(tip);
  expect(git('write-tree')).toBe(index);
  expect(git('show-ref', '--heads')).toBe(refs);
  expect(readFileSync(join(repo, 'old.ts'), 'utf8')).toBe('private\n');
  expect(existsSync(join(repo, 'new.ts'))).toBe(false);
});

it('recovers an interrupted checkout of a literal glob path and keeps an unrelated staged file', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'aip-recovery-literal-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  // A file whose name is a glob on purpose: the delivered paths are literal pathspecs.
  writeFileSync(join(repo, '*.txt'), 'before\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  const tip = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, '*.txt'), 'delivered\n');
  git('add', '-A');
  const commit = git('commit-tree', git('write-tree'), '-p', tip, '-m', 'delivery');
  git('read-tree', '--reset', '-u', tip);
  const journal = {
    ref: 'refs/heads/main',
    marker: `refs/aip/recovery/deliveries/${'d'.repeat(64)}`,
    tip,
    commit,
  };
  await recordCheckout(repo, journal);
  git('read-tree', '-m', '-u', tip, commit);
  writeFileSync(join(repo, 'private.txt'), 'private\n');
  git('add', 'private.txt');
  const staged = git('rev-parse', ':private.txt');
  expect(await recoverCheckout(repo, journal.ref, journal.marker)).toBeNull();
  expect(git('rev-parse', 'HEAD')).toBe(commit);
  expect(git('diff', '--cached', '--name-only')).toBe('private.txt');
  expect(git('rev-parse', ':private.txt')).toBe(staged);
  expect(readFileSync(join(repo, 'private.txt'), 'utf8')).toBe('private\n');
  expect(readFileSync(join(repo, '*.txt'), 'utf8')).toBe('delivered\n');
});

it('recovers an interrupted checkout and keeps unrelated staged changes', async () => {
  const { repo, git, journal } = setup();
  await recordCheckout(repo, journal);
  git('read-tree', '-m', '-u', journal.tip, journal.commit);
  writeFileSync(join(repo, 'private.txt'), 'private\n');
  git('add', 'private.txt');
  const staged = git('rev-parse', ':private.txt');
  expect(await recoverCheckout(repo, journal.ref, journal.marker)).toBeNull();
  expect(git('rev-parse', 'HEAD')).toBe(journal.commit);
  expect(git('diff', '--cached', '--name-only')).toBe('private.txt');
  expect(git('rev-parse', ':private.txt')).toBe(staged);
  expect(readFileSync(join(repo, 'private.txt'), 'utf8')).toBe('private\n');
});

it('retries when interruption occurred before checkout with unrelated staged changes', async () => {
  const { repo, git, journal } = setup();
  await recordCheckout(repo, journal);
  writeFileSync(join(repo, 'private.txt'), 'private\n');
  git('add', 'private.txt');
  const index = git('write-tree');
  expect(await recoverCheckout(repo, journal.ref, journal.marker)).toBeNull();
  expect(git('write-tree')).toBe(index);
  expect(git('rev-parse', 'HEAD')).toBe(journal.tip);
  expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('before\n');
});

it('refuses recovery when the delivered file was staged after checkout', async () => {
  const { repo, git, journal } = setup();
  await recordCheckout(repo, journal);
  git('read-tree', '-m', '-u', journal.tip, journal.commit);
  writeFileSync(join(repo, 'file'), 'mine after checkout\n');
  git('add', 'file');
  const index = git('write-tree');
  const refs = git('show-ref');
  expect(await recoverCheckout(repo, journal.ref, journal.marker)).toContain(
    'index changed since checkout',
  );
  expect(git('write-tree')).toBe(index);
  expect(git('show-ref')).toBe(refs);
  expect(git('rev-parse', 'HEAD')).toBe(journal.tip);
  expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('mine after checkout\n');
});

it('refuses a run file staged between the overlap check and the target checkout', async () => {
  const { repo, git, journal } = setup();
  const refs = git('show-ref');
  const index = git('ls-files', '--stage');
  // The only entry the staging may leave behind is the delivered blob of the run file itself.
  const stagedIndex = index.replace(
    git('rev-parse', `${journal.tip}:file`),
    git('rev-parse', `${journal.commit}:file`),
  );
  // Directly before the two-tree checkout the user stages exactly the result of the run, with no
  // lock held: the branch move must not take that entry for the work of the delivery.
  const restore = watch(
    repo,
    (args) => args[0] === 'read-tree' && args[1] === '-m',
    async (repository) => {
      writeFileSync(join(repository, 'file'), 'delivered\n');
      add(repository, 'file');
    },
  );
  let outcome;
  try {
    outcome = await advanceCheckedOut(
      repo,
      journal.ref,
      journal.marker,
      journal.tip,
      journal.commit,
    );
  } finally {
    restore();
  }
  expect(outcome).toMatchObject({ kind: 'refused', files: ['file'] });
  // The target ref and HEAD, the full index and the working file stay as the user staged them.
  expect(git('rev-parse', 'HEAD')).toBe(journal.tip);
  expect(git('rev-parse', journal.ref)).toBe(journal.tip);
  expect(git('show-ref')).toBe(refs);
  expect(git('diff', '--cached', '--name-only')).toBe('file');
  expect(git('rev-parse', ':file')).toBe(git('rev-parse', `${journal.commit}:file`));
  expect(git('ls-files', '--stage')).toBe(stagedIndex);
  expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('delivered\n');
  expect(existsSync(join(repo, '.git', 'aip-target-delivery.json'))).toBe(false);
  const kept = git('ls-files', '--stage');
  // The retry refuses the same way, and taking the staging back delivers one commit.
  const again = await advanceCheckedOut(
    repo,
    journal.ref,
    journal.marker,
    journal.tip,
    journal.commit,
  );
  expect(again).toMatchObject({ kind: 'refused', files: ['file'] });
  expect(git('show-ref')).toBe(refs);
  expect(git('ls-files', '--stage')).toBe(kept);
  execFileSync('git', ['reset', '-q', '--', 'file'], { cwd: repo });
  execFileSync('git', ['checkout', '--', 'file'], { cwd: repo });
  expect(
    await advanceCheckedOut(repo, journal.ref, journal.marker, journal.tip, journal.commit),
  ).toBeNull();
  expect(git('rev-parse', 'HEAD')).toBe(journal.commit);
  expect(git('show', '--name-only', '--format=', 'HEAD')).toBe('file');
  expect(git('rev-parse', journal.marker)).toBe(journal.commit);
});

it('refuses other content staged before the target checkout and keeps the staging', async () => {
  const { repo, git, journal } = setup();
  const refs = git('show-ref');
  const index = git('ls-files', '--stage');
  const mine = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: repo,
    input: 'mine\n',
    encoding: 'utf8',
  }).trim();
  const stagedIndex = index.replace(git('rev-parse', `${journal.tip}:file`), mine);
  const restore = watch(
    repo,
    (args) => args[0] === 'read-tree' && args[1] === '-m',
    async (repository) => {
      writeFileSync(join(repository, 'file'), 'mine\n');
      add(repository, 'file');
    },
  );
  let outcome;
  try {
    outcome = await advanceCheckedOut(
      repo,
      journal.ref,
      journal.marker,
      journal.tip,
      journal.commit,
    );
  } finally {
    restore();
  }
  expect(outcome).toMatchObject({ kind: 'refused', files: ['file'], conflict: true });
  expect(git('rev-parse', 'HEAD')).toBe(journal.tip);
  expect(git('show-ref')).toBe(refs);
  expect(git('diff', '--cached', '--name-only')).toBe('file');
  expect(git('ls-files', '--stage')).toBe(stagedIndex);
  expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('mine\n');
  execFileSync('git', ['reset', '-q', '--', 'file'], { cwd: repo });
  execFileSync('git', ['checkout', '--', 'file'], { cwd: repo });
  expect(
    await advanceCheckedOut(repo, journal.ref, journal.marker, journal.tip, journal.commit),
  ).toBeNull();
  expect(git('rev-parse', 'HEAD')).toBe(journal.commit);
});

it('finishes an interrupted target checkout on recovery without a second commit', async () => {
  const { repo, git, journal } = setup();
  writeFileSync(join(repo, 'private.txt'), 'private\n');
  git('add', 'private.txt');
  const staged = git('rev-parse', ':private.txt');
  // A stop right after the two-tree checkout wrote the temporary index and the files.
  const restore = interrupt(repo, (args) => args[0] === 'read-tree' && args[1] === '-m');
  try {
    await expect(
      advanceCheckedOut(repo, journal.ref, journal.marker, journal.tip, journal.commit),
    ).rejects.toThrow('interrupted delivery');
  } finally {
    restore();
  }
  expect(git('rev-parse', 'HEAD')).toBe(journal.tip);
  expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('delivered\n');
  expect(
    JSON.parse(readFileSync(join(repo, '.git', 'aip-target-delivery.json'), 'utf8')).phase,
  ).toBe('prepared');
  // The recovery proves the checkout by the temporary index and finishes with one commit.
  expect(await recoverCheckout(repo, journal.ref, journal.marker)).toBeNull();
  expect(git('rev-parse', 'HEAD')).toBe(journal.commit);
  expect(git('show', '--name-only', '--format=', 'HEAD')).toBe('file');
  expect(git('rev-parse', journal.marker)).toBe(journal.commit);
  expect(git('diff', '--cached', '--name-only')).toBe('private.txt');
  expect(git('rev-parse', ':private.txt')).toBe(staged);
  expect(readFileSync(join(repo, 'private.txt'), 'utf8')).toBe('private\n');
  expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('delivered\n');
  expect(existsSync(join(repo, '.git', 'aip-target-delivery.json'))).toBe(false);
});

it('removes the index lock a stopped target delivery left behind when recovery finishes it', async () => {
  const { repo, git, journal } = setup();
  const token = 'd'.repeat(32);
  await recordCheckout(repo, {
    ...journal,
    phase: 'installed',
    checkout: { index: 'aip-target-delivery-r22.index', token },
  });
  // The stop left the entries of the delivery in the index and its own lock behind: that lock
  // blocks every index command of the user and every later delivery until it is removed.
  git('read-tree', '-m', '-u', journal.tip, journal.commit);
  const lock = join(repo, '.git', 'index.lock');
  writeFileSync(lock, token);
  expect(await recoverCheckout(repo, journal.ref, journal.marker)).toBeNull();
  expect(git('rev-parse', 'HEAD')).toBe(journal.commit);
  expect(git('show', '--name-only', '--format=', 'HEAD')).toBe('file');
  expect(git('rev-parse', journal.marker)).toBe(journal.commit);
  expect(git('rev-parse', ':file')).toBe(git('rev-parse', `${journal.commit}:file`));
  expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('delivered\n');
  expect(existsSync(lock)).toBe(false);
  expect(existsSync(join(repo, '.git', 'aip-target-delivery.json'))).toBe(false);
});

it('respects a foreign index lock of an interrupted installed target delivery', async () => {
  const { repo, git, journal } = setup();
  const token = 'd'.repeat(32);
  await recordCheckout(repo, {
    ...journal,
    phase: 'installed',
    checkout: { index: 'aip-target-delivery-r22.index', token },
  });
  git('read-tree', '-m', '-u', journal.tip, journal.commit);
  const lock = join(repo, '.git', 'index.lock');
  writeFileSync(lock, 'another Git owner');
  const refs = git('show-ref');
  const index = git('ls-files', '--stage');
  const contents = readFileSync(join(repo, '.git', 'aip-target-delivery.json'), 'utf8');
  expect(await recoverCheckout(repo, journal.ref, journal.marker)).toContain('the index is locked');
  expect(git('rev-parse', 'HEAD')).toBe(journal.tip);
  expect(git('show-ref')).toBe(refs);
  expect(git('ls-files', '--stage')).toBe(index);
  expect(readFileSync(lock, 'utf8')).toBe('another Git owner');
  expect(readFileSync(join(repo, '.git', 'aip-target-delivery.json'), 'utf8')).toBe(contents);
});
