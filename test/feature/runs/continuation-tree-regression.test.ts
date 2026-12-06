import { mkdir, mkdtemp, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { copyTemplateRepo } from '../../fixtures/template-repo.ts';
import { runGit } from '../../../src/platform/git/runner.ts';
import { verificationInputLimits } from '../../../src/platform/git/verification/bounded.ts';
import { readGitVerificationInputs } from '../../../src/platform/git/verification/inputs.ts';
import { readContinuationTree } from '../../../src/feature/runs/services/verification/continuation/tree.ts';
import { readContinuationFacts } from '../../../src/feature/runs/services/verification/continuation/facts.ts';
import type { Attempt, Group, RunState } from '../../../src/feature/runs/types/index.ts';

describe('continuation changed paths independent of input digest', () => {
  it('binds the observation digest to exact paths even when tree bytes do not change', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aip-tree-'));
    const tree = join(directory, 'repo');
    try {
      copyTemplateRepo(tree, '', { 'tracked.txt': 'base\n' });
      await writeFile(join(tree, 'a'), 'unchanged a\n');
      await writeFile(join(tree, 'b'), 'unchanged b\n');
      const exclude = join(tree, '.git', 'info', 'exclude');
      await writeFile(exclude, 'a\n');
      const original = await readContinuationTree(tree, 'HEAD');
      const originalInputs = await readGitVerificationInputs(tree, []);
      await writeFile(exclude, 'b\n');
      const substituted = await readContinuationTree(tree, 'HEAD');
      expect(await readGitVerificationInputs(tree, [])).toEqual(originalInputs);
      expect(original.changedPaths).toEqual(['b']);
      expect(substituted.changedPaths).toEqual(['a']);
      expect(original.complete).toBe(true);
      expect(substituted.complete).toBe(true);
      // The manifest's digest equality rule cannot confirm the substituted list.
      expect(substituted.digest).not.toBe(original.digest);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('binds the observation digest to its base even for equivalent revisions', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aip-tree-'));
    const tree = join(directory, 'repo');
    try {
      copyTemplateRepo(tree, '', { 'tracked.txt': 'base\n' });
      const original = await readContinuationTree(tree, 'HEAD');
      const otherBase = await readContinuationTree(tree, 'HEAD^{commit}');
      expect(original.complete).toBe(true);
      expect(otherBase.complete).toBe(true);
      expect(otherBase.changedPaths).toEqual(original.changedPaths);
      expect(otherBase.digest).not.toBe(original.digest);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('includes ignored submitted files and directories, but not ordinary ignored output', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aip-tree-'));
    const tree = join(directory, 'repo');
    try {
      copyTemplateRepo(tree, '', { '.gitignore': 'included.txt\nincluded/\noutput.txt\n' });
      await mkdir(join(tree, 'included'));
      await writeFile(join(tree, 'included.txt'), 'explicit ignored input\n');
      await writeFile(join(tree, 'included', 'nested.txt'), 'included directory input\n');
      await writeFile(join(tree, 'output.txt'), 'ordinary ignored output\n');
      const state = {
        run: {
          id: 'run',
          baseCommit: 'HEAD',
          config: { workspace: { include: ['included.txt', 'included/', 'missing.txt'] } },
        },
      } as RunState;
      const result = await readContinuationFacts(
        { physicallyReady: () => true },
        state,
        { slug: 'group' } as Group,
        {} as Attempt,
        tree,
      );
      expect(result.tree.changedPaths).toEqual(['included.txt', 'included/nested.txt']);
      expect(result.tree.complete).toBe(true);
      expect(result.tree.digest).not.toBeNull();
      expect(result.tree.reasons).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('includes both staged rename names even when the working destination matches the index', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aip-tree-'));
    const tree = join(directory, 'repo');
    try {
      copyTemplateRepo(tree, '', { 'old.ts': 'export const answer = 42;\n' });
      await rename(join(tree, 'old.ts'), join(tree, 'new.ts'));
      await runGit(tree, ['add', '-A']);
      const result = await readContinuationTree(tree, 'HEAD');
      expect(result.changedPaths).toEqual(['new.ts', 'old.ts']);
      expect(result.complete).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('retains tracked and untracked paths when an ignored oversized file defeats the digest', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'aip-tree-'));
    const tree = join(directory, 'repo');
    try {
      copyTemplateRepo(tree, '', { '.gitignore': 'ignored.bin\n', 'old.ts': 'before\n' });
      await writeFile(join(tree, 'old.ts'), 'after\n');
      await writeFile(join(tree, 'new.ts'), 'new\n');
      await writeFile(join(tree, 'ignored.bin'), '');
      await truncate(join(tree, 'ignored.bin'), verificationInputLimits.fileBytes + 1);
      const result = await readContinuationTree(tree, 'HEAD');
      expect(result.changedPaths).toEqual(['new.ts', 'old.ts']);
      expect(result.digest).toBeNull();
      expect(result.complete).toBe(false);
      expect(result.reasons).toEqual(['inputs-unreadable']);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
