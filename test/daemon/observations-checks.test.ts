import { describe, expect, it } from 'vitest';
import { executionFixture } from './managed-checks-execution.ts';
import {
  heldImplementation,
  managedConfig,
  progressConfig,
  value,
  worker,
} from './managed-checks-helpers.ts';
import { until } from './harness.ts';
import type { ObservationsView } from '../../src/feature/runs/types/index.ts';
import { singleUnitScope } from '../../src/feature/runs/types/index.ts';

describe('managed check observations with a trusted controlled executor and fake monotonic clock', () => {
  it('parses trusted structured failure keys without saving noisy diagnostic paths or gluing causes', async () => {
    const f = await executionFixture();
    const { h } = f;
    let client: Awaited<ReturnType<typeof worker>> | undefined;
    try {
      const { state, group, attempt, token } = await heldImplementation(h, 1, true);
      client = await worker(h, token);
      const singleUnit = singleUnitScope(state, group, attempt);
      let previousId: string | undefined;
      for (const [index, cause] of ['causeA', 'causeA', 'causeB'].entries()) {
        const requested = value<{ receiptId: string }>(
          await client.call('request', {
            checkId: 'gate',
            singleUnit,
            ...(previousId
              ? { rerun: { previousId, reason: 'Controlled independent verification' } }
              : {}),
          }),
        );
        await until('structured diagnostic check start', () => f.starts === index + 1);
        await f.finish(index, 1, {
          parser: 'aip-check-v1',
          checkId: 'gate',
          testId: 'parser.fixture',
          causeClass: 'assertion',
          causeCode: cause,
          path: `/tmp/diagnostic-secret-${index}/fixture.ts`,
          timestamp: `noisy-time-${index}`,
        });
        await until(
          'structured receipt persistence',
          () => state.verificationReceipts?.[index]?.status === 'failed',
        );
        await until('structured check released', () => f.releases === index + 1);
        previousId = requested.receiptId;
      }
      const receipts = state.verificationReceipts!;
      expect(receipts[0]!.completion!.failureFingerprint).toEqual(
        receipts[1]!.completion!.failureFingerprint,
      );
      expect(receipts[2]!.completion!.failureFingerprint).not.toEqual(
        receipts[1]!.completion!.failureFingerprint,
      );
      expect(JSON.stringify(receipts)).not.toMatch(/diagnostic-secret|noisy-time/);
      const view = (await h.call('run_observations', {
        runId: state.run.id,
        group: group.slug,
      })) as ObservationsView;
      expect(view.observations!.activity.repeated_check).toBe(1);
      expect(view.observations!.progress).toContainEqual({
        kind: 'check_changed',
        ref: 'receipt:2',
      });
    } finally {
      await client?.close();
      await h.close();
    }
  }, 30000);

  it.each([true, false])(
    'P10-R06: long correct check does not trigger enforce recovery (telemetry=%s)',
    async (telemetry) => {
      let time = 100;
      const f = await executionFixture(progressConfig, null, {
        telemetry,
        observationClock: { epoch: 'check-clock', now: () => time },
      });
      const { h } = f;
      let client: Awaited<ReturnType<typeof worker>> | undefined;
      try {
        const { state, group, attempt, token } = await heldImplementation(h, 1, true, 'enforce');
        client = await worker(h, token);
        const request = { checkId: 'gate', singleUnit: singleUnitScope(state, group, attempt) };
        const first = value<{ receiptId: string }>(await client.call('request', request));
        await until('one physical check start', () => f.starts === 1);
        const same = value<{ receiptId: string }>(await client.call('request', request));
        expect(same.receiptId).toBe(first.receiptId);
        expect(f.starts).toBe(1);
        const args = { runId: state.run.id, group: group.slug, attempt: attempt.seq };
        time += 600000;
        expect(
          ((await h.call('run_observations', args)) as ObservationsView).decision,
        ).toBeUndefined();
        await f.finish(0, 0);
        await until(
          'successful check receipt',
          () => state.verificationReceipts?.[0]?.status === 'passed',
        );
        const view = (await h.call('run_observations', args)) as ObservationsView;
        if (telemetry) expect(view.observations!.durations.check).toBe(600000);
        else {
          expect(view.observations!.durations.check).toBeUndefined();
          expect(view.unknownFields).toContain('check');
        }
        expect(view.observations!.durations.wait).toBeUndefined();
        expect(view.observations!.durations.inference).toBeUndefined();
        expect(view.unknownFields).toContain('network');
        expect(view.observations!.progress).toContainEqual({ kind: 'receipt', ref: 'receipt:0' });
        expect(view.decision).toMatchObject({
          class: 'progress',
          action: 'continue',
          disposition: 'unchanged',
          refs: ['receipt:0'],
        });
        expect(group.status).toBe('running');
        expect(group.singleUnit?.admissions).toHaveLength(1);
        expect(group.singleUnit?.continuation?.continuations ?? 0).toBe(0);
        expect(view.references[0]).toMatchObject({ ref: 'receipt:0', log: 'available' });
        expect(JSON.stringify(view)).not.toContain(f.stdout);
        expect(JSON.stringify(view)).not.toContain(f.stderr);
        expect(await h.call('run_observations', args)).toEqual(view);
        expect(f.starts).toBe(1);
        expect(attempt.model).toBe('anthropic/sonnet');
        expect(group.singleUnit?.unitId).toBe('one');
        await h.restart();
        const restored = (await h.call('run_observations', args)) as ObservationsView;
        expect(restored.observations!.durations.check).toBe(view.observations!.durations.check);
        expect(f.starts).toBe(1);
        await h.running.application.services.verificationLogs.sweep([state.run.id], []);
        const missing = (await h.call('run_observations', args)) as ObservationsView;
        expect(missing.references[0]).toMatchObject({ ref: 'receipt:0', log: 'unavailable' });
        expect(missing.references[0]).not.toHaveProperty('logRef');
        expect(await h.call('run_observations', args)).toEqual(missing);
        expect(f.starts).toBe(1);
      } finally {
        await client?.close();
        await h.close();
      }
    },
    30000,
  );

  it.each([true, false])(
    'does not substitute drain or cleanup for direct exit telemetry (exit telemetry=%s)',
    async (exitTelemetry) => {
      let time = 100;
      let drained = false;
      let cleaning = false;
      let releaseDrain!: () => void;
      let releaseCleanup!: () => void;
      const drain = new Promise<void>((resolve) => {
        releaseDrain = resolve;
      });
      const cleanup = new Promise<void>((resolve) => {
        releaseCleanup = resolve;
      });
      const f = await executionFixture(managedConfig, null, {
        telemetry: true,
        exitTelemetry,
        observationClock: { epoch: 'exit-before-drain', now: () => time },
        async drain() {
          drained = true;
          await drain;
        },
        async cleanup() {
          cleaning = true;
          await cleanup;
        },
      });
      const { h } = f;
      let client: Awaited<ReturnType<typeof worker>> | undefined;
      try {
        const { state, group, attempt, token } = await heldImplementation(h, 1, true);
        client = await worker(h, token);
        value(
          await client.call('request', {
            checkId: 'gate',
            singleUnit: singleUnitScope(state, group, attempt),
          }),
        );
        await until('physical check start', () => f.starts === 1);
        time = 200;
        await f.finish(0, 0);
        await until('exit before held drain', () => drained);
        const args = { runId: state.run.id, group: group.slug, attempt: attempt.seq };
        const duringDrain = (await h.call('run_observations', args)) as ObservationsView;
        expect(duringDrain.observations!.durations.check).toBe(exitTelemetry ? 100 : undefined);
        expect(duringDrain.observations!.open.filter((s) => s.kind === 'check')).toHaveLength(
          exitTelemetry ? 0 : 1,
        );
        time = 400;
        releaseDrain();
        await until('cleanup after drained exit', () => cleaning);
        const duringCleanup = (await h.call('run_observations', args)) as ObservationsView;
        expect(duringCleanup.observations!.durations.check).toBe(exitTelemetry ? 100 : undefined);
        time = 700;
        releaseCleanup();
        await until('check terminal after cleanup', () => f.releases === 1);
        const finished = (await h.call('run_observations', args)) as ObservationsView;
        expect(state.verificationReceipts?.[0]?.status).toBe('passed');
        expect(finished.observations!.durations.check).toBe(exitTelemetry ? 100 : undefined);
        expect(finished.observations!.open.filter((s) => s.kind === 'check')).toHaveLength(0);
        if (!exitTelemetry) expect(finished.observations!.coverage).toBe('partial');
      } finally {
        releaseDrain();
        releaseCleanup();
        await client?.close();
        await h.close();
      }
    },
    30000,
  );

  it('unions two overlapping physical check intervals without calling either agent wait', async () => {
    let time = 100;
    const config = managedConfig
      .replace(
        'argv: [npm, run, check], cwd: . }',
        'argv: [npm, run, check], cwd: . }, { id: gate2, command: npm run check2, scope: final, source: fixture, revision: v1, argv: [npm, run, check2], cwd: . }',
      )
      .replace('allow_commands: [npm run check]', 'allow_commands: [npm run check, npm run check2]')
      .replace(
        'required_checks: [npm run check]',
        'required_checks: [npm run check, npm run check2]',
      );
    const f = await executionFixture(config, null, {
      telemetry: true,
      observationClock: { epoch: 'parallel-checks', now: () => time },
    });
    const { h } = f;
    let client: Awaited<ReturnType<typeof worker>> | undefined;
    try {
      const { state, group, attempt, token } = await heldImplementation(h, 1, true);
      client = await worker(h, token);
      const singleUnit = singleUnitScope(state, group, attempt);
      value(await client.call('request', { checkId: 'gate', singleUnit }));
      await until('first check', () => f.starts === 1);
      time = 200;
      value(await client.call('request', { checkId: 'gate2', singleUnit }));
      await until('parallel check', () => f.starts === 2);
      time = 300;
      await f.finish(0, 0);
      await until('first completion', () => !!state.verificationReceipts?.[0]?.completion);
      time = 400;
      await f.finish(1, 0);
      await until('second completion', () => !!state.verificationReceipts?.[1]?.completion);
      const view = (await h.call('run_observations', {
        runId: state.run.id,
        group: group.slug,
      })) as ObservationsView;
      expect(view.observations!.durations.check).toBe(300);
      expect(view.observations!.durations.wait).toBeUndefined();
      expect(f.starts).toBe(2);
      expect(view.observations!.open.filter((s) => s.kind === 'check')).toEqual([]);
    } finally {
      await client?.close();
      await h.close();
    }
  }, 30000);
});
