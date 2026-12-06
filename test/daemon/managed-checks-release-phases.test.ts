import { expect, it, vi } from 'vitest';
import { RunChecksService } from '../../src/feature/runs/services/verification/checks.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation } from './managed-checks-helpers.ts';
import { until } from './harness.ts';

it.each(['registration', 'completion'] as const)(
  'retries terminal persistence without repeating a successful one-shot %s release',
  async (phase) => {
    const fixture = await executionFixture();
    const { h, execution } = fixture;
    let finish: ReturnType<typeof vi.spyOn> | undefined;
    let interrupt: ReturnType<typeof vi.spyOn> | undefined;
    try {
      const { state, group, token } = await heldImplementation(h);
      const { checks, verification } = h.running.application.services.runs;
      let releases = 0;
      const release = async () => {
        if (++releases > 1) throw new Error('one-shot release repeated');
      };
      if (phase === 'registration') {
        const supports = execution.supports.bind(execution);
        execution.supports = async (...args) => ({ ...(await supports(...args)), release });
        execution.register = async () => {
          throw new Error('registration refused');
        };
      } else {
        const register = execution.register.bind(execution);
        execution.register = async (...args) => ({ ...(await register(...args)), release });
        finish = vi
          .spyOn(verification, 'finish')
          .mockRejectedValue(new Error('finish write failed'));
      }
      interrupt = vi
        .spyOn(verification, 'interrupt')
        .mockRejectedValue(new Error('interrupt write failed'));
      await checks.request({ token, checkId: 'gate' });
      if (phase === 'completion') await fixture.finish(0, 1);
      await until('physical release succeeded', () => releases === 1);
      // Drain the failed execution, then retry the durable phase twice.
      await expect(checks.stop()).rejects.toThrow('managed check cleanup failed');
      expect(checks.hasActive(state.run.id, group.slug)).toBe(true);
      expect(releases).toBe(1);
      interrupt.mockRestore();
      await checks.stop();
      expect(releases).toBe(1);
      expect(checks.hasActive(state.run.id, group.slug)).toBe(false);
      expect(state.verificationReceipts![0]!.status).toBe('interrupted');
    } finally {
      finish?.mockRestore();
      interrupt?.mockRestore();
      await h.close();
    }
  },
  30_000,
);

it('a new service reconciles crash-surviving protection even after durable completion', async () => {
  const fixture = await executionFixture();
  const { h, execution } = fixture;
  let unavailable = true;
  try {
    const { state, group, token } = await heldImplementation(h);
    const { checks, verification, engine, states } = h.running.application.services.runs;
    const register = execution.register.bind(execution);
    let locked = true;
    let attempted = false;
    execution.register = async (...args) => {
      const lease = await register(...args);
      return {
        ...lease,
        async release() {
          attempted = true;
          if (unavailable) throw new Error('release service offline');
          locked = false;
          await lease.release();
        },
      };
    };
    const check = await checks.request({ token, checkId: 'gate' });
    await fixture.finish(0, 1);
    await until('terminal before failed release', () => attempted);
    expect(state.verificationReceipts![0]!.completion?.exitCode).toBe(1);
    expect(locked).toBe(true);
    // A fresh service has no in-memory job/lease. Recovery uses durable identity,
    // not that old job or renewed worker permissions.
    const reconciled: string[] = [];
    const recovered = new RunChecksService({
      engine,
      states,
      verification,
      now: Date.now,
      effects: h.running.application.services.runs.effects,
      execution: {
        ...execution,
        async reconcile(receipt) {
          reconciled.push(receipt.id);
          locked = false;
        },
      },
    });
    await recovered.recover();
    expect(reconciled).toEqual([check.receiptId]);
    expect(locked).toBe(false);
    expect(state.verificationReceipts![0]!.completion?.exitCode).toBe(1);
    expect(fixture.starts).toBe(1);
    unavailable = false;
    await checks.stop();
    expect(checks.hasActive(state.run.id, group.slug)).toBe(false);
  } finally {
    unavailable = false;
    await h.close();
  }
}, 30_000);
