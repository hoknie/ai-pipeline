import {
  mkdtempSync,
  readFileSync,
  renameSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { attemptDirectory, git } from '../../../src/platform/git/index.ts';
import { workspaceOf } from '../../../src/feature/runs/services/effects/worktrees.ts';
import { readyWorkspace } from '../../../src/feature/runs/services/effects/prepare/workspace.ts';
import { verifyWorkspaceIdentity } from '../../../src/feature/runs/services/effects/prepare/workspace-identity.ts';
import type { EffectDependencies } from '../../../src/feature/runs/services/effects/context.ts';
import { groupRef, runRef } from '../../../src/feature/runs/types/index.ts';
import { fixture } from './unit/continuation-fixture.ts';

async function workspace() {
  const f = fixture({}, false);
  const repository = mkdtempSync(join(tmpdir(), 'aip-workspace-proof-'));
  await git(repository, 'init');
  writeFileSync(join(repository, 'lib.ts'), 'original\n');
  await git(repository, 'add', '.');
  await git(
    repository,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '-m',
    'fixture',
  );
  f.state.run.repository = repository;
  await git(repository, 'update-ref', runRef(f.state.run), 'HEAD');
  const deps = {
    network: { ensureFresh: vi.fn().mockResolvedValue({ state: 'up' }) },
  } as unknown as EffectDependencies;
  const fail = vi.fn();
  const tree = (await readyWorkspace(deps, f.state, f.group, fail))!;
  expect(fail).not.toHaveBeenCalled();
  writeFileSync(join(tree, 'partial.txt'), 'retained\n');
  f.group.singleUnit!.admissions[0]!.spawned = true;
  return { ...f, repository, tree, deps, fail };
}

describe('interrupted implementation workspace identity', () => {
  it('fails closed when an older spawned owner has no saved workspace identity', async () => {
    const f = await workspace();
    const folder = dirname(attemptDirectory(workspaceOf(f.state), f.state.run.id, f.group.slug, 1));
    unlinkSync(join(folder, 'workspace-identity.json'));
    expect(await readyWorkspace(f.deps, f.state, f.group, f.fail)).toBeNull();
    expect(f.fail).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'git',
        message: expect.stringContaining('identity is unavailable'),
      }),
    );
    expect(existsSync(join(folder, 'workspace-identity.json'))).toBe(false);
    expect(readFileSync(join(f.tree, 'partial.txt'), 'utf8')).toBe('retained\n');
  });

  it('keeps the existing dirty tree and accepts its original identity', async () => {
    const f = await workspace();
    expect(await readyWorkspace(f.deps, f.state, f.group, f.fail)).toBe(f.tree);
    await expect(verifyWorkspaceIdentity(f.state, f.group)).resolves.toBeUndefined();
    expect(readFileSync(join(f.tree, 'partial.txt'), 'utf8')).toBe('retained\n');
  });

  it.each(['missing', 'foreign', 'same-repository'] as const)(
    'refuses a %s tree before ensure or network preparation',
    async (replacement) => {
      const f = await workspace();
      const saved = `${f.tree}-retained`;
      renameSync(f.tree, saved);
      if (replacement === 'foreign') {
        mkdirSync(f.tree);
        await git(f.tree, 'init');
        writeFileSync(join(f.tree, 'foreign.txt'), 'do not touch\n');
      } else if (replacement === 'same-repository') {
        // Re-register a new tree at the old path, even with the right repository/ref.
        await git(f.repository, 'worktree', 'repair', saved);
        await git(
          f.repository,
          'worktree',
          'add',
          '--detach',
          f.tree,
          groupRef(f.state.run, f.group.slug),
        );
      }
      f.deps.network.ensureFresh = vi.fn();
      expect(await readyWorkspace(f.deps, f.state, f.group, f.fail)).toBeNull();
      expect(f.fail).toHaveBeenCalledWith(expect.objectContaining({ kind: 'git' }));
      expect(f.deps.network.ensureFresh).not.toHaveBeenCalled();
      expect(readFileSync(join(saved, 'partial.txt'), 'utf8')).toBe('retained\n');
      if (replacement === 'missing') expect(existsSync(f.tree)).toBe(false);
      if (replacement === 'foreign')
        expect(readFileSync(join(f.tree, 'foreign.txt'), 'utf8')).toBe('do not touch\n');
      await expect(verifyWorkspaceIdentity(f.state, f.group)).rejects.toThrow();
    },
  );
});
