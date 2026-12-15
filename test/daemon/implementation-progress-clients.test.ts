import { describe, expect, it, vi } from 'vitest';
import { startDaemon } from '../../src/app/index.ts';
import { singleUnitScope, type ObservationsView } from '../../src/feature/runs/types/index.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation, progressConfig, value, worker } from './managed-checks-helpers.ts';
import { codeCalls } from './implementation-continuation-helpers.ts';
import { cliEntry, readDecisionClients } from './progress-clients.ts';
import { until } from './harness.ts';
import { controlledLaunch, writers } from './implementation-supervisor.ts';

vi.mock('../../src/feature/agents/services/supervisor.ts', async (original) => {
  const native = await original<typeof import('../../src/feature/agents/services/supervisor.ts')>();
  return {
    ...native,
    launchProcess: (...args: Parameters<typeof native.launchProcess>) =>
      controlledLaunch(native.launchProcess, ...args),
  };
});

describe('implementation progress on the authorized observation transports', () => {
  it.each(['off', 'observe'] as const)(
    'preserves the writer and reports the canonical evidence in %s mode',
    async (mode) => {
      const f = await executionFixture(progressConfig, null, {
        now: () => 1000,
        environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
        runtime: { startDaemon, entry: [process.execPath, cliEntry], cliState: true },
      });
      const { h } = f;
      let client: Awaited<ReturnType<typeof worker>> | undefined;
      try {
        const { state, group, attempt, token } = await heldImplementation(h, 1, true, mode);
        client = await worker(h, token);
        const args = { runId: state.run.id, group: group.slug, attempt: attempt.seq };
        const read = () => h.call('run_observations', args) as Promise<ObservationsView>;
        const singleUnit = singleUnitScope(state, group, attempt);
        let previousId: string | undefined;
        // Unknown diagnostic is not a matching failure. Only the next three receipts match.
        for (let i = 0; i < 4; i++) {
          const request = {
            checkId: 'gate',
            singleUnit,
            ...(previousId ? { rerun: { previousId, reason: 'independent verification' } } : {}),
          };
          const receipt = value<{ receiptId: string }>(await client.call('request', request));
          await f.finish(
            i,
            1,
            i === 0
              ? undefined
              : {
                  parser: 'aip-check-v1',
                  checkId: 'gate',
                  testId: 'ui.fixture',
                  causeClass: 'assertion',
                  causeCode: 'missing',
                },
          );
          await until('managed check released', () => f.releases === i + 1);
          previousId = receipt.receiptId;
          const { decision } = await read();
          if (mode === 'off') expect(decision).toBeUndefined();
          else if (i === 0) expect(decision?.class).toBe('unknown');
          else if (i < 3) expect(decision?.class).not.toBe('repeated-error');
        }
        const { ipc, cli, mcp } = await readDecisionClients(
          h,
          state.run.id,
          group.slug,
          attempt.seq,
        );
        expect(cli.decision).toEqual(ipc.decision);
        expect(mcp.decision).toEqual(ipc.decision);
        if (mode === 'observe') {
          expect(ipc.decision).toMatchObject({
            mode,
            class: 'repeated-error',
            reason: expect.any(String),
          });
          for (const ref of ['receipt:1', 'receipt:2', 'receipt:3']) {
            expect(ipc.references).toContainEqual(
              expect.objectContaining({ ref, log: 'available' }),
            );
          }
        }
        expect(group.status).toBe('running');
        expect(codeCalls(h)).toHaveLength(1);
        expect(group.singleUnit?.admissions).toHaveLength(1);
        expect(group.rejections).toEqual({});
        await expect(
          h.call('run_observations', { ...args, group: 'not-this-group' }),
        ).rejects.toThrow('scope');
        await h.running.application.services.verificationLogs.sweep([state.run.id], []);
        const lost = await read();
        expect(lost.decision).toEqual(ipc.decision);
        expect(
          lost.references
            .filter((ref) => ref.ref.startsWith('receipt:'))
            .every((ref) => ref.log === 'unavailable' && !ref.logRef),
        ).toBe(true);
        expect(f.starts).toBe(4);
        h.open('implementation');
        const tree = writers.findLast((w) => w.cwd === codeCalls(h)[0]!.cwd)!;
        await until('fake CLI exited without a report', () => tree.cliExited);
        await tree.proveExit();
        await until('physical no-report exit', () => attempt.reason?.kind === 'no_report');
        await h.restart();
        expect((await read()).decision).toEqual(ipc.decision);
        expect(codeCalls(h)).toHaveLength(1);
      } finally {
        h.open('implementation');
        await client?.close();
        for (const tree of writers.filter((w) => codeCalls(h).some((c) => c.cwd === w.cwd)))
          await tree.proveExit();
        await h.close();
      }
    },
    30000,
  );
});
