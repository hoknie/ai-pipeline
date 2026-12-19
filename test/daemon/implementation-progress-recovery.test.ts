import { describe, expect, it, vi } from 'vitest';
import { singleUnitScope, type ObservationsView } from '../../src/feature/runs/types/index.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation, progressConfig, value, worker } from './managed-checks-helpers.ts';
import { agentCalls, codeCalls } from './implementation-continuation-helpers.ts';
import { controlledLaunch, writers } from './implementation-supervisor.ts';
import { settle, until } from './harness.ts';

vi.mock('../../src/feature/agents/services/supervisor.ts', async (original) => {
  const native = await original<typeof import('../../src/feature/agents/services/supervisor.ts')>();
  return {
    ...native,
    launchProcess: (...args: Parameters<typeof native.launchProcess>) =>
      controlledLaunch(native.launchProcess, ...args),
  };
});

describe('pre-review recovery through the worker, daemon and durable admission', () => {
  it.each(['off', 'observe', 'enforce'] as const)(
    'P10-R06/R07: same evidence in %s, with recovery only in enforce',
    async (mode) => {
      const f = await executionFixture(progressConfig, null, {
        now: () => 1000,
        environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
      });
      const { h } = f;
      let client: Awaited<ReturnType<typeof worker>> | undefined;
      try {
        const { state, group, attempt, token } = await heldImplementation(h, 1, true, mode);
        const args = { runId: state.run.id, group: group.slug, attempt: attempt.seq };
        const read = () => h.call('run_observations', args) as Promise<ObservationsView>;
        h.script({
          plan: [
            {},
            { usage: [{ input: 4, output: 2 }], waitFor: h.gate('replan'), noReport: true },
          ],
        });
        const first = writers.findLast((w) => w.cwd === codeCalls(h)[0]!.cwd && !w.cliExited)!;
        client = await worker(h, token);
        let previousId: string | undefined;
        for (let i = 0; i < 3; i++) {
          const scope = singleUnitScope(state, group, attempt);
          const r = value<{ receiptId: string }>(
            await client.call('request', {
              checkId: 'gate',
              singleUnit: scope,
              ...(previousId
                ? { rerun: { previousId, reason: 'Independent controlled run' } }
                : {}),
            }),
          );
          previousId = r.receiptId;
          await f.finish(i, 1, {
            parser: 'aip-check-v1',
            checkId: 'gate',
            testId: 'parser.fixture',
            causeClass: 'assertion',
            causeCode: 'missing-input',
          });
          await until('receipt stored and check released', () => f.releases === i + 1);
        }
        const proposed = (await read()).decision;
        const refs = ['receipt:0', 'receipt:1', 'receipt:2'];
        if (mode !== 'enforce') {
          if (mode === 'off') expect(proposed).toBeUndefined();
          else
            expect(proposed).toMatchObject({
              class: 'repeated-error',
              disposition: 'observed',
              refs,
            });
          await settle(h);
          expect(first.stopped).toBe(false);
          expect(group.status).toBe('running');
          expect(group.rejections).toEqual({});
          expect(group.singleUnit?.admissions).toHaveLength(1);
          expect(group.singleUnit?.continuation?.continuations ?? 0).toBe(0);
          expect(agentCalls(h).map((c) => c.step)).toEqual(['plan', 'code']);
          expect(f.starts).toBe(3);
          return;
        }
        expect(proposed).toMatchObject({
          class: 'repeated-error',
          disposition: 'awaiting_exit',
          refs,
        });
        await until('writer stopped on threshold', () => first.stopped);
        expect(group.rejections).toEqual({});
        expect(group.singleUnit?.admissions).toHaveLength(1);
        first.allowExit();
        await until(
          'daemon accounted CLI exit without tree proof',
          () => !!group.singleUnit?.admissions[0]?.pendingExit,
        );
        await settle(h);
        expect(agentCalls(h).map((c) => c.step)).toEqual(['plan', 'code']);
        await first.proveExit();
        await until(
          'one recovery process',
          () => agentCalls(h).filter((c) => c.step === 'plan').length === 2,
        );
        const planner = group.attempts.at(-1)!;
        expect(planner.input.review).toMatchObject({ role: 'recovery', reviewerStep: 'review' });
        expect(JSON.stringify(planner.input.continuationEnvelope)).toContain('receipt:2');
        expect(group.singleUnit?.admissions).toHaveLength(2);
        expect(group.singleUnit?.continuation?.continuations).toBe(1);
        expect((await read()).decision?.id).toBe(proposed!.id);
        const recoveryScope = singleUnitScope(state, group, planner);
        await h.call('report', {
          token: agentCalls(h).at(-1)!.workerToken,
          singleUnit: recoveryScope,
          verdict: 'done',
          summary: 'Check the fixture prerequisite',
          feedback: null,
          questions: null,
          strategy: {
            summary: 'Inspect missing fixture input without weakening the assertion',
            slices: [
              { title: 'Verify setup', acceptance: 'Production criterion remains unchanged' },
            ],
          },
        });
        h.open('replan');
        const last = writers.filter((w) => w.cwd === first.cwd).at(-1)!;
        await until('planner CLI exit', () => last.cliExited);
        await last.proveExit();
        await until('wallet blocks return to implementation', () => group.status === 'needs_human');
        expect(group.humanOnly).toBeTruthy();
        expect(group.singleUnit?.continuation?.stopReason).toBe('max_continuations');
        await h.call('queue_settings', { repository: h.repo, autoAnswer: true });
        for (let i = 0; i < 2; i++) {
          await h.restart();
          const restored = h.running.application.services.runs.states.get(args.runId).groups[0]!;
          expect(restored.singleUnit?.continuation?.continuations).toBe(1);
          expect(restored.decisions).toHaveLength(0);
          expect(restored.humanOnly).toBeTruthy();
          expect((await read()).decision?.id).toBe(proposed!.id);
          expect(agentCalls(h).map((c) => c.step)).toEqual(['plan', 'code', 'plan']);
          expect(f.starts).toBe(3);
        }
      } finally {
        h.open('implementation');
        h.open('replan');
        await client?.close();
        for (const writer of writers.filter((w) => codeCalls(h).some((c) => c.cwd === w.cwd)))
          await writer.proveExit();
        await h.close();
      }
    },
    30000,
  );
});
