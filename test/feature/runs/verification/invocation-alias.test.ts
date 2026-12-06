import { mkdir, realpath, rm, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { serviceHarness } from './service-harness.ts';

describe('durable binding of canonically approved invocation aliases', () => {
  it.each(['cwd', 'worktree'] as const)(
    'records completion from the same accepted %s alias after reload',
    async (alias) => {
      const h = await serviceHarness();
      try {
        if (alias === 'cwd') {
          await mkdir(join(h.options.worktree, 'nested'));
          await symlink('nested', join(h.options.worktree, 'alias'));
          h.attempt.input.review!.verification!.checks[0]!.cwd = 'nested';
          h.options.cwd = 'alias';
        } else {
          const path = join(h.directory, 'worktree-alias');
          await symlink(h.options.worktree, path);
          h.options.worktree = path;
        }
        const begun = await h.begin();
        const saved = h.store.runs.loadRun(h.state.run.id)!;
        const started = saved.verificationReceipts![0]!;
        expect(started.invocationPaths).toEqual({
          worktree: resolve(h.options.worktree),
          cwd: resolve(h.options.worktree, h.options.cwd),
        });
        expect(started.resolvedCwd).toBe(await realpath(join(h.options.worktree, h.options.cwd)));
        h.states.add(saved);
        await h.service.finish(saved.run.id, begun.id, h.facts, h.options);
        const receipt = h.store.runs.loadRun(saved.run.id)!.verificationReceipts![0]!;
        expect(receipt.completion).toMatchObject({ ...h.facts, logComplete: true });
        expect(receipt.completion!.logDigest).toBeTruthy();
        expect(receipt.status).toBe(alias === 'worktree' ? 'passed' : 'unknown');
        // An in-tree symlink is conservatively an unsupported fingerprint input.
      } finally {
        await h.close();
      }
    },
  );

  it.each(['cwd', 'worktree'] as const)(
    'keeps exit facts when the accepted %s alias becomes unavailable',
    async (alias) => {
      const h = await serviceHarness();
      try {
        const path = join(h.directory, 'alias');
        await symlink(h.options.worktree, path);
        if (alias === 'worktree') h.options.worktree = path;
        else h.options.cwd = path;
        const begun = await h.begin();
        h.states.add(h.store.runs.loadRun(h.state.run.id)!);
        await rm(path);
        await h.service.finish(h.state.run.id, begun.id, h.facts, h.options);
        const receipt = h.store.runs.loadRun(h.state.run.id)!.verificationReceipts![0]!;
        expect(receipt.status).toBe('unknown');
        expect(receipt.completion).toMatchObject({ ...h.facts, after: null });
        expect(receipt.completion!.logDigest).toBeTruthy();
      } finally {
        await h.close();
      }
    },
  );

  it.each(['argv', 'cwd', 'worktree'] as const)(
    'rejects a foreign %s before recording exit for an accepted alias',
    async (field) => {
      const h = await serviceHarness();
      try {
        const alias = join(h.directory, 'alias');
        await symlink(h.options.worktree, alias);
        h.options.worktree = alias;
        const begun = await h.begin();
        const options = { ...h.options };
        if (field === 'argv') options.argv = ['npm', 'run', 'other'];
        else options[field] = join(h.directory, 'foreign');
        await expect(h.service.finish(h.state.run.id, begun.id, h.facts, options)).rejects.toThrow(
          'verification inputs do not match the bound invocation',
        );
        expect(h.state.verificationReceipts![0]).toMatchObject({
          status: 'running',
          completion: null,
        });
        expect(h.state.verificationReceipts![0]!.observation).toBeUndefined();
        await h.service.finish(h.state.run.id, begun.id, h.facts, h.options);
        expect(h.state.verificationReceipts![0]!.status).toBe('passed');
      } finally {
        await h.close();
      }
    },
  );

  it('records an unknown exit instead of trusting a retargeted accepted alias', async () => {
    const h = await serviceHarness();
    try {
      const alias = join(h.directory, 'alias');
      await symlink(h.options.worktree, alias);
      h.options.cwd = alias;
      const begun = await h.begin();
      await rm(alias);
      await symlink(h.directory, alias);
      await h.service.finish(h.state.run.id, begun.id, h.facts, h.options);
      const receipt = h.state.verificationReceipts![0]!;
      expect(receipt.status).toBe('unknown');
      expect(receipt.completion).toMatchObject({ ...h.facts, after: null });
    } finally {
      await h.close();
    }
  });

  it('preserves strict fallback for older records without producer path binding', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      const saved = h.store.runs.loadRun(h.state.run.id)!;
      delete saved.verificationReceipts![0]!.invocationPaths;
      h.store.runs.saveRun(saved);
      h.states.add(saved);
      await expect(
        h.service.finish(saved.run.id, begun.id, h.facts, { ...h.options, cwd: 'foreign' }),
      ).rejects.toThrow('verification inputs do not match the bound invocation');
      await h.service.finish(saved.run.id, begun.id, h.facts, h.options);
      expect(h.store.runs.loadRun(saved.run.id)!.verificationReceipts![0]!.status).toBe('passed');
    } finally {
      await h.close();
    }
  });

  it('never persists secret literals from a canonically approved producer alias', async () => {
    const h = await serviceHarness();
    try {
      const alias = join(h.directory, 'SECRET-alias');
      await symlink(h.options.worktree, alias);
      h.options.cwd = alias;
      h.options.secretValues = ['SECRET'];
      await expect(h.begin()).rejects.toThrow(/invocation is not approved/i);
      expect(h.state.verificationReceipts ?? []).toEqual([]);
      expect(h.store.runs.loadRun(h.state.run.id)?.verificationReceipts ?? []).toEqual([]);
    } finally {
      await h.close();
    }
  });
});
