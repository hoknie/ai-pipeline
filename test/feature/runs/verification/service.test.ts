import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { resolveVerificationReport } from '../../../../src/feature/runs/types/verification/reports.ts';
import { serviceHarness } from './service-harness.ts';
import { transition } from '../../../../src/feature/runs/machine/index.ts';
import { verificationLogScope } from '../../../../src/feature/runs/services/verification/context.ts';

describe('durable verification receipt orchestration, without a command runner', () => {
  it('retains receipt logs through actual retry and clean transitions', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      await h.service.finish(h.state.run.id, begun.id, h.facts, h.options);
      const receipt = h.state.verificationReceipts![0]!;
      const descriptor = await h.logs.inspect(verificationLogScope(receipt), receipt.logRef);
      const stop = () => {
        transition(h.state, { kind: 'cancel', group: 'group-1' }, 1800);
        const seq = h.state.groups[0]!.attempts.at(-1)!.seq;
        transition(
          h.state,
          {
            kind: 'attempt_exited',
            group: 'group-1',
            seq,
            exit: {
              sessionId: null,
              usage: null,
              failure: { kind: 'interrupted' },
              outsideChanges: [],
            },
          },
          1800,
        );
      };
      stop();
      transition(h.state, { kind: 'retry', group: 'group-1' }, 1900);
      h.store.runs.saveRun(h.state);
      await h.logs.sweep([h.state.run.id], [receipt.logRef]);
      expect(await h.logs.verify(descriptor)).toBe(true);
      stop();
      transition(h.state, { kind: 'clean' }, 2000);
      h.store.runs.saveRun(h.state);
      await h.logs.sweep([h.state.run.id], [receipt.logRef]);
      expect(h.state.run.cleanedAt).toBe(2000);
      expect(await h.logs.verify(descriptor)).toBe(true);
      expect(h.store.runs.loadRun(h.state.run.id)!.verificationReceipts).toEqual([receipt]);
    } finally {
      await h.close();
    }
  });

  it('keeps a committed result after a crash following the receipt write and ignores identical replay', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      const save = h.store.runs.saveRun.bind(h.store.runs);
      vi.spyOn(h.store.runs, 'saveRun')
        .mockImplementationOnce(save)
        .mockImplementationOnce((state) => {
          save(state);
          throw new Error('injected crash after commit');
        });
      await expect(h.service.finish(h.state.run.id, begun.id, h.facts, h.options)).rejects.toThrow(
        'after commit',
      );
      const restarted = h.store.runs.loadRun(h.state.run.id)!;
      expect(restarted.verificationReceipts![0]!.status).toBe('passed');
      h.states.add(restarted);
      await h.service.finish(restarted.run.id, begun.id, h.facts, h.options);
      expect(h.store.runs.loadRun(restarted.run.id)!.verificationReceipts).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  it('does not infer completion from a sealed success message without a terminal event', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      await h.logs.append(begun.logRef, 'stdout', Buffer.from('passed'));
      await h.logs.seal(begun.logRef);
      const restarted = h.store.runs.loadRun(h.state.run.id)!;
      expect(restarted.verificationReceipts![0]!.status).toBe('running');
      expect(restarted.verificationReceipts![0]!.completion).toBeNull();
    } finally {
      await h.close();
    }
  });

  it('cannot attest either endpoint when the check itself edited a source', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      await writeFile(join(h.options.worktree, 'source.ts'), 'check rewrote source');
      await h.service.finish(h.state.run.id, begun.id, h.facts, h.options);
      expect(h.state.verificationReceipts![0]!.status).toBe('unknown');
    } finally {
      await h.close();
    }
  });

  it('seals bytes before terminal commit, resolves fresh facts under a live barrier, and replays idempotently', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      expect(await h.begin()).toEqual(begun);
      await h.logs.append(begun.logRef, 'stdout', Buffer.from('all tests passed\n'));
      expect(h.store.runs.loadRun(h.state.run.id)!.verificationReceipts?.[0]?.status).toBe(
        'running',
      );
      await h.service.finish(h.state.run.id, begun.id, h.facts, h.options);
      const receipt = h.state.verificationReceipts![0]!;
      expect(receipt.status).toBe('passed');
      expect(receipt.completion?.logDigest).toBeTruthy();
      expect(await h.begin()).toEqual(begun);
      await h.service.finish(h.state.run.id, begun.id, h.facts, h.options);
      const prepared = (await h.service.prepare(h.state, {
        kind: 'report',
        group: 'group-1',
        seq: h.attempt.seq,
        report: {
          verdict: 'done',
          summary: 'done',
          feedback: null,
          implementation: { files: [], resolutions: [], checks: [{ receiptId: begun.id }] },
        },
      }))!;
      expect(h.held()).toBe(true);
      const implementation = {
        files: ['source.ts'],
        resolutions: [],
        checks: [{ receiptId: begun.id }],
      };
      expect(
        resolveVerificationReport(implementation, ['npm test'], prepared.context).problem,
      ).toBeNull();
      await prepared.release();
      expect(h.held()).toBe(false);
      expect(h.store.runs.loadRun(h.state.run.id)!.verificationReceipts).toEqual(
        h.state.verificationReceipts,
      );
    } finally {
      await h.close();
    }
  });

  it.each(['before-seal', 'after-seal-before-receipt'] as const)(
    'does not leave false passed after failure %s',
    async (point) => {
      const h = await serviceHarness();
      try {
        const begun = await h.begin();
        if (point === 'before-seal')
          vi.spyOn(h.logs, 'seal').mockRejectedValueOnce(new Error('injected seal crash'));
        else
          vi.spyOn(h.store.runs, 'saveRun')
            .mockImplementationOnce(h.store.runs.saveRun.bind(h.store.runs))
            .mockImplementationOnce(() => {
              throw new Error('injected database crash');
            });
        await expect(
          h.service.finish(h.state.run.id, begun.id, h.facts, h.options),
        ).rejects.toThrow('injected');
        expect(h.state.verificationReceipts![0]!.status).toBe('running');
        expect(h.store.runs.loadRun(h.state.run.id)!.verificationReceipts![0]!.status).toBe(
          'running',
        );
        await h.service.finish(h.state.run.id, begun.id, h.facts, h.options);
        expect(h.state.verificationReceipts![0]!.status).toBe('unknown');
        expect(h.state.verificationReceipts).toHaveLength(1);
      } finally {
        await h.close();
      }
    },
  );

  it.each(['missing', 'corrupt', 'post-edit'] as const)(
    'preserves history but refuses reuse after %s',
    async (change) => {
      const h = await serviceHarness();
      try {
        const begun = await h.begin();
        await h.logs.append(begun.logRef, 'stderr', Buffer.from('diagnostics'));
        await h.service.finish(h.state.run.id, begun.id, h.facts, h.options);
        if (change === 'post-edit')
          await writeFile(join(h.options.worktree, 'source.ts'), 'changed');
        else if (change === 'missing') await rm(join(h.logRoot, h.state.run.id, begun.logRef));
        else
          await writeFile(join(h.logRoot, h.state.run.id, `${begun.logRef}_stderr_0`), 'corrupt');
        h.attempt.report = {
          verdict: 'done',
          summary: 'done',
          feedback: null,
          implementation: { files: [], resolutions: [], checks: [{ receiptId: begun.id }] },
        };
        const prepared = (await h.service.prepare(h.state, {
          kind: 'attempt_exited',
          group: 'group-1',
          seq: h.attempt.seq,
          exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
        }))!;
        expect(
          resolveVerificationReport(
            { files: [], resolutions: [], checks: [{ receiptId: begun.id }] },
            ['npm test'],
            prepared.context,
          ).problem,
        ).not.toBeNull();
        await prepared.release();
        expect(h.state.verificationReceipts![0]!.status).toBe('passed');
      } finally {
        await h.close();
      }
    },
  );

  it('does not use equal endpoint hashes as a substitute for a consumption barrier', async () => {
    const h = await serviceHarness();
    try {
      const begun = await h.begin();
      await h.service.finish(h.state.run.id, begun.id, h.facts, h.options);
      h.options.isolation = 'unknown';
      h.attempt.report = {
        verdict: 'done',
        summary: 'done',
        feedback: null,
        implementation: { files: [], resolutions: [], checks: [{ receiptId: begun.id }] },
      };
      const prepared = (await h.service.prepare(h.state, {
        kind: 'commit_succeeded',
        group: 'group-1',
        seq: h.attempt.seq,
      }))!;
      expect(
        resolveVerificationReport(
          { files: [], resolutions: [], checks: [{ receiptId: begun.id }] },
          ['npm test'],
          prepared.context,
        ).problem,
      ).toContain('unknown');
      await prepared.release();
    } finally {
      await h.close();
    }
  });
});
