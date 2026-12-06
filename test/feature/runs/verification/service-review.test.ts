import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { serviceHarness } from './service-harness.ts';

describe('verification observer boundary regressions', () => {
  it.each(['argv', 'cwd'] as const)(
    'rejects observed %s mismatch before creating an intent',
    async (field) => {
      const h = await serviceHarness();
      try {
        if (field === 'argv') h.options.argv = ['npm', 'run', 'other'];
        else {
          await mkdir(join(h.options.worktree, 'other'));
          h.options.cwd = 'other';
        }
        await expect(h.begin()).rejects.toThrow(/verification/);
        expect(h.state.verificationReceipts ?? []).toEqual([]);
      } finally {
        await h.close();
      }
    },
  );

  it('rejects invocation mismatch at finish without replacing observed facts', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      h.options.argv = ['npm', 'run', 'other'];
      await expect(h.service.finish(h.state.run.id, begun.id, h.facts, h.options)).rejects.toThrow(
        /verification/,
      );
      expect(h.state.verificationReceipts![0]!.status).toBe('running');
    } finally {
      await h.close();
    }
  });

  it('does not turn a presealed log and stream loss into passed', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      await h.logs.seal(begun.logRef);
      await h.service.finish(h.state.run.id, begun.id, h.facts, h.options, ['stream-loss']);
      expect(h.state.verificationReceipts![0]!.status).toBe('unknown');
      expect(h.state.verificationReceipts![0]!.completion!.logComplete).toBe(false);
    } finally {
      await h.close();
    }
  });

  it('does not resample a restored tree as the lost exit observation after a database crash', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      await writeFile(join(h.options.worktree, 'source.ts'), 'B');
      vi.spyOn(h.store.runs, 'saveRun')
        .mockImplementationOnce(h.store.runs.saveRun.bind(h.store.runs))
        .mockImplementationOnce(() => {
          throw new Error('database crash');
        });
      await expect(h.service.finish(h.state.run.id, begun.id, h.facts, h.options)).rejects.toThrow(
        'database crash',
      );
      await writeFile(join(h.options.worktree, 'source.ts'), 'source');
      await h.service.finish(h.state.run.id, begun.id, h.facts, h.options);
      expect(h.state.verificationReceipts![0]!.status).toBe('unknown');
    } finally {
      await h.close();
    }
  });

  it('keeps durable and live state identical when a postcommit subscriber throws', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      vi.spyOn(h.publish, 'runSaved')
        .mockImplementationOnce(() => {})
        .mockImplementationOnce(() => {
          throw new Error('subscriber crash');
        });
      // Receipt transactions are already durable: a failed subscriber must not
      // masquerade as a failed admission/completion and strand its process owner.
      await expect(
        h.service.finish(h.state.run.id, begun.id, h.facts, h.options),
      ).resolves.toBeUndefined();
      expect(h.publish.runSaved).toHaveBeenCalledTimes(2);
      expect(h.state.verificationReceipts![0]!.status).toBe('passed');
      expect(h.store.runs.loadRun(h.state.run.id)!.verificationReceipts).toEqual(
        h.state.verificationReceipts,
      );
      const reordered = {
        cancelled: false,
        timedOut: false,
        signal: null,
        exitCode: 0,
        endedAt: h.facts.endedAt,
        eventId: h.facts.eventId,
      };
      await h.service.finish(h.state.run.id, begun.id, reordered, h.options);
      await expect(
        h.service.finish(h.state.run.id, begun.id, { ...h.facts, exitCode: 1 }, h.options),
      ).rejects.toThrow('conflicting');
      expect(h.store.runs.loadRun(h.state.run.id)!.verificationReceipts).toEqual(
        h.state.verificationReceipts,
      );
    } finally {
      await h.close();
    }
  });

  it('preserves failed exit processing when the verification tree no longer exists', async () => {
    const h = await serviceHarness();
    try {
      await h.begin();
      await rm(h.options.worktree, { recursive: true });
      const acquire = vi.spyOn(h.inputs, 'acquire');
      await h.engine.apply(h.state, {
        kind: 'attempt_exited',
        group: 'group-1',
        seq: h.attempt.seq,
        exit: {
          sessionId: null,
          usage: null,
          failure: { kind: 'interrupted' },
          outsideChanges: [],
        },
      });
      expect(h.attempt.status).not.toBe('running');
      expect(acquire).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  it.each(['acquire', 'missing-cwd'] as const)(
    'treats %s failure as unknown evidence instead of dropping lifecycle events',
    async (failure) => {
      const h = await serviceHarness();
      try {
        const begun = await h.begin();
        await h.service.finish(h.state.run.id, begun.id, h.facts, h.options);
        h.attempt.report = {
          verdict: 'done',
          summary: 'done',
          feedback: null,
          implementation: { files: [], resolutions: [], checks: [{ receiptId: begun.id }] },
        };
        if (failure === 'acquire')
          vi.spyOn(h.inputs, 'acquire').mockRejectedValueOnce(new Error('barrier unavailable'));
        else await rm(h.options.worktree, { recursive: true });
        await h.engine.apply(h.state, {
          kind: 'attempt_exited',
          group: 'group-1',
          seq: h.attempt.seq,
          exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
        });
        expect(h.attempt.status).toBe('failed');
        expect(h.attempt.reason).toMatchObject({ kind: 'git' });
      } finally {
        await h.close();
      }
    },
  );

  it('only reads receipts actually presented by a consuming report', async () => {
    const h = await serviceHarness();
    try {
      await h.begin();
      const acquire = vi.spyOn(h.inputs, 'acquire');
      const inspect = vi.spyOn(h.logs, 'inspect');
      const prepared = await h.service.prepare(h.state, {
        kind: 'report',
        group: 'group-1',
        seq: h.attempt.seq,
        report: {
          verdict: 'done',
          summary: 'done',
          feedback: null,
          implementation: { files: [], resolutions: [], checks: [{ receiptId: 'foreign' }] },
        },
      });
      expect(inspect).not.toHaveBeenCalled();
      await prepared?.release();
      acquire.mockClear();
      expect(
        await h.service.prepare(h.state, {
          kind: 'report',
          group: 'group-1',
          seq: h.attempt.seq,
          report: { verdict: 'needs_human', summary: 'question', feedback: 'help' },
        }),
      ).toBeUndefined();
      expect(acquire).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });
});
