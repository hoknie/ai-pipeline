import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { serviceHarness } from './service-harness.ts';

describe('immutable exit observations across publication failures', () => {
  it('freezes loss codes before a failed seal without persisting producer diagnostics', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      const losses = ['producer error with SECRET'];
      const seal = vi.spyOn(h.logs, 'seal').mockRejectedValueOnce(new Error('seal unavailable'));
      await expect(
        h.service.finish(h.state.run.id, begun.id, h.facts, h.options, losses),
      ).rejects.toThrow('seal unavailable');
      const saved = h.store.runs.loadRun(h.state.run.id)!;
      expect(saved.verificationReceipts![0]!.observation!.losses).toEqual(['stream-loss']);
      expect(JSON.stringify(saved.verificationReceipts)).not.toContain('SECRET');
      h.states.add(saved);
      seal.mockClear();
      await expect(h.service.finish(saved.run.id, begun.id, h.facts, h.options)).rejects.toThrow(
        'conflicting verification completion',
      );
      expect(seal).not.toHaveBeenCalled();
      await h.service.finish(saved.run.id, begun.id, h.facts, h.options, losses);
      expect(h.store.runs.loadRun(saved.run.id)!.verificationReceipts![0]!.status).toBe('unknown');
    } finally {
      await h.close();
    }
  });

  it('never resamples A after an A→B→A run and failure before seal publication', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      await writeFile(join(h.options.worktree, 'source.ts'), 'B');
      vi.spyOn(h.logs, 'seal').mockRejectedValueOnce(new Error('before publication'));
      await expect(h.service.finish(h.state.run.id, begun.id, h.facts, h.options)).rejects.toThrow(
        'before publication',
      );
      const saved = h.store.runs.loadRun(h.state.run.id)!;
      expect(saved.verificationReceipts![0]!.observation).toEqual({ facts: h.facts, losses: [] });
      h.states.add(saved);
      await writeFile(join(h.options.worktree, 'source.ts'), 'source');
      await h.service.finish(saved.run.id, begun.id, h.facts, h.options);
      const receipt = h.store.runs.loadRun(saved.run.id)!.verificationReceipts![0]!;
      expect(receipt.status).toBe('unknown');
      expect(receipt.completion!.after).toBeNull();
    } finally {
      await h.close();
    }
  });

  it('cannot treat a cached seal returned after failed inspect as newly observed', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      await h.logs.seal(begun.logRef, [], 'older-observation');
      vi.spyOn(h.logs, 'inspect').mockRejectedValueOnce(new Error('inspect unavailable'));
      await h.service.finish(h.state.run.id, begun.id, h.facts, h.options);
      expect(h.state.verificationReceipts![0]!.status).toBe('unknown');
      expect(h.state.verificationReceipts![0]!.completion!.after).toBeNull();
    } finally {
      await h.close();
    }
  });

  it.each([0, 1])(
    'records exit %s when the bound cwd was deleted, without later upgrading',
    async (exitCode) => {
      const h = await serviceHarness();
      try {
        const begun = await h.begin();
        await rm(h.options.worktree, { recursive: true });
        const facts = { ...h.facts, exitCode };
        await h.service.finish(h.state.run.id, begun.id, facts, h.options);
        const receipt = h.state.verificationReceipts![0]!;
        expect(receipt.status).toBe(exitCode === 0 ? 'unknown' : 'failed');
        expect(receipt.completion).toMatchObject({ ...facts, after: null });
        expect(receipt.completion!.logDigest).toBeTruthy();
        const saved = h.store.runs.loadRun(h.state.run.id)!;
        h.states.add(saved);
        await mkdir(h.options.worktree, { recursive: true });
        await writeFile(join(h.options.worktree, 'source.ts'), 'source');
        await h.service.finish(saved.run.id, begun.id, facts, h.options);
        expect(h.store.runs.loadRun(saved.run.id)!.verificationReceipts![0]).toEqual(receipt);
      } finally {
        await h.close();
      }
    },
  );

  it('rejects contradictory loss replay after a complete passed, including after reload', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      await h.service.finish(h.state.run.id, begun.id, h.facts, h.options);
      const saved = h.store.runs.loadRun(h.state.run.id)!;
      expect(saved.verificationReceipts![0]!.status).toBe('passed');
      h.states.add(saved);
      const seal = vi.spyOn(h.logs, 'seal');
      await expect(
        h.service.finish(saved.run.id, begun.id, h.facts, h.options, ['stream-loss']),
      ).rejects.toThrow('conflicting verification completion');
      await h.service.finish(saved.run.id, begun.id, h.facts, h.options);
      expect(seal).not.toHaveBeenCalled();
      expect(h.store.runs.loadRun(saved.run.id)!.verificationReceipts).toEqual(
        saved.verificationReceipts,
      );
    } finally {
      await h.close();
    }
  });
});
