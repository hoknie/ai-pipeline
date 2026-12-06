import { describe, expect, it } from 'vitest';
import type { WorkerCheckResult } from '../../src/feature/runs/types/verification/worker.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation, value, worker, type Worker } from './managed-checks-helpers.ts';
import { until } from './harness.ts';

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

describe('managed report/check input reservation order', () => {
  it.each(['report-first', 'check-first'] as const)(
    'refuses the competing path before its asynchronous lease acquisition: %s',
    async (order) => {
      const fixture = await executionFixture();
      const { h } = fixture;
      const gate = latch();
      let client: Worker | undefined;
      try {
        const { state, token } = await heldImplementation(h);
        client = await worker(h, token);
        const { receiptId } = value<WorkerCheckResult>(
          await client.call('request', { checkId: 'gate' }),
        );
        await fixture.finish(0, 0);
        await until('completed check released its protection', () =>
          Boolean(state.verificationReceipts?.[0]?.completion),
        );
        await until(
          'check lifecycle settled',
          () =>
            !h.running.application.services.runs.checks.hasActive(
              state.run.id,
              state.groups[0]!.slug,
            ),
        );
        const report = () =>
          h.call('report', {
            token,
            verdict: 'done',
            summary: 'Checked candidate',
            feedback: null,
            questions: null,
            implementation: { files: [], resolutions: [], checks: [{ receiptId }] },
          });
        const request = () =>
          client!.call('request', {
            checkId: 'gate',
            rerun: { previousId: receiptId, reason: 'Confirm the candidate' },
          });
        let waiting = false;
        if (order === 'report-first') {
          const acquire = fixture.inputs.acquire.bind(fixture.inputs);
          fixture.inputs.acquire = async (...args) => {
            waiting = true;
            await gate.promise;
            return acquire(...args);
          };
          const reporting = report();
          await until('report reserved before physical acquisition', () => waiting);
          expect(await request()).toMatchObject({
            isError: true,
            content: [{ type: 'text', text: expect.stringContaining('protection') }],
          });
          gate.release();
          await reporting;
        } else {
          const supports = fixture.execution.supports.bind(fixture.execution);
          fixture.execution.supports = async (...args) => {
            waiting = true;
            await gate.promise;
            return supports(...args);
          };
          const requesting = request();
          await until('check reserved before physical acquisition', () => waiting);
          await expect(report()).rejects.toThrow(/unknown|protection|fresh/);
          gate.release();
          await requesting;
          await fixture.finish(1, 0);
        }
      } finally {
        gate.release();
        await client?.close();
        await h.close();
      }
    },
    30_000,
  );
});
