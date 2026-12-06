import { describe, expect, it, vi } from 'vitest';
import { readContinuationFacts } from '../../src/feature/runs/services/index.ts';
import { worktreePath } from '../../src/feature/runs/services/effects/worktrees.ts';
import { transition, type Effect } from '../../src/feature/runs/machine/index.ts';
import { executionFixture } from './managed-checks-execution.ts';
import {
  heldImplementation,
  managedConfig,
  value,
  worker,
  type Worker,
} from './managed-checks-helpers.ts';
import { until } from './harness.ts';

const config = managedConfig.replace(
  '    feature:\n',
  '    feature:\n      continuation_envelope: { version: 1 }\n',
);

describe('receipt and handoff replay are independent of continuation reads', () => {
  it.each(['before-ack', 'after-ack'] as const)(
    'recovers %s without projecting an unacknowledged handoff as accepted',
    async (phase) => {
      const fixture = await executionFixture(config);
      const { h } = fixture;
      let client: Worker | undefined;
      let restore = () => {};
      try {
        const { state, group, attempt, token } = await heldImplementation(h);
        client = await worker(h, token);
        const { receiptId } = value<{ receiptId: string }>(
          await client.call('request', { checkId: 'gate' }),
        );
        await fixture.finish(0, 0);
        await until(
          'saved receipt before report',
          () => state.verificationReceipts?.[0]?.status === 'passed',
        );
        const runs = h.running.application.services.runs;
        const perform = runs.effects.perform.bind(runs.effects);
        const held: Effect[] = [];
        const spy = vi
          .spyOn(runs.effects, 'perform')
          .mockImplementation(async (current, effects) => {
            const handoff = effects.filter(
              (effect) => effect.kind === 'commit' && effect.seq === attempt.seq,
            );
            held.push(...handoff);
            return perform(
              current,
              phase === 'before-ack'
                ? effects.filter((effect) => !handoff.includes(effect))
                : effects,
            );
          });
        restore = () => spy.mockRestore();
        h.script({ review: [{ waitFor: h.gate('review'), noReport: true }] });
        await h.call('report', {
          token,
          verdict: 'done',
          summary: 'Checked candidate',
          feedback: null,
          questions: null,
          implementation: { files: [], resolutions: [], checks: [{ receiptId }] },
        });
        h.open('implementation');
        await until(
          'handoff boundary',
          () =>
            held.length === 1 &&
            attempt.report?.handoff === (phase === 'before-ack' ? 'committing' : 'accepted'),
        );
        expect(attempt.report?.handoff).toBe(phase === 'before-ack' ? 'committing' : 'accepted');
        const receipt = structuredClone(state.verificationReceipts![0]!);
        restore();
        await h.restart();
        const reopened = h.running.application.services.runs.states.get(state.run.id);
        const recoveredGroup = reopened.groups[0]!;
        const recoveredAttempt = recoveredGroup.attempts.find((one) => one.seq === attempt.seq)!;
        expect(reopened.verificationReceipts).toEqual([receipt]);
        expect(recoveredAttempt.report?.handoff === 'accepted').toBe(phase === 'after-ack');
        const snapshot = structuredClone(reopened);
        const read = () =>
          readContinuationFacts(
            {
              inputs: fixture.inputs,
              logs: h.running.application.services.verificationLogs,
              physicallyReady: () => true,
            },
            reopened,
            recoveredGroup,
            recoveredAttempt,
            worktreePath(reopened, recoveredGroup),
          );
        const first = await read();
        expect(first.checks[0]).toMatchObject({
          receiptId,
          outcome: 'passed',
          outputAvailable: true,
        });
        expect(first.checks[0]!.summary).toContain(fixture.stderr);
        expect(await read()).toEqual(first);
        expect(reopened).toEqual(snapshot);
        expect(fixture.starts).toBe(1);
        // Replaying an exit after recovery must not emit a second transfer effect.
        const replay = structuredClone(reopened);
        const effects = transition(
          replay,
          {
            kind: 'attempt_exited',
            group: recoveredGroup.slug,
            seq: attempt.seq,
            exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
          },
          Date.now(),
        );
        expect(
          effects.filter((effect) => effect.kind === 'commit' || effect.kind === 'start_attempt'),
        ).toEqual([]);
      } finally {
        restore();
        await client?.close();
        await h.close();
      }
    },
    30_000,
  );
});
