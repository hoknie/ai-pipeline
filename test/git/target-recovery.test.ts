import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { recordCheckout, recoverCheckout } from '../../src/platform/git/target/recovery.ts';
import { advanceCheckedOut } from '../../src/platform/git/target/checked-out.ts';
import { terminalFacts } from '../../src/app/improvements/history.ts';
import { transition } from '../../src/feature/runs/machine/index.ts';
import { finish, step, run } from '../feature/runs/helpers.ts';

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

it('does not promote an index lock checkout failure into a harness conflict', async () => {
  const { repo, git, journal } = setup();
  writeFileSync(join(repo, '.git', 'index.lock'), 'another Git owner');
  const outcome = await advanceCheckedOut(
    repo,
    journal.ref,
    journal.marker,
    journal.tip,
    journal.commit,
  );
  expect(outcome).toEqual({
    kind: 'refused',
    reason: expect.stringContaining('index.lock'),
    files: [],
  });
  expect(git('rev-parse', 'HEAD')).toBe(journal.tip);
  expect(readFileSync(join(repo, 'file'), 'utf8')).toBe('before\n');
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
  const clear = await recordCheckout(repo, journal);
  await clear();
  await expect(clear()).resolves.toBeUndefined();
  const path = join(repo, '.git', 'aip-target-delivery.json');
  const next = { ...journal, marker: `refs/aip/next/deliveries/${'b'.repeat(64)}` };
  const clearNext = await recordCheckout(repo, next);
  const contents = readFileSync(path, 'utf8');
  await clear();
  expect(readFileSync(path, 'utf8')).toBe(contents);
  await clearNext();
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
