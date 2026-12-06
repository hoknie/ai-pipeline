import { expect, it } from 'vitest';
import type { VerificationExecutionAdmission } from '../../src/feature/runs/ports/index.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation } from './managed-checks-helpers.ts';
import { until } from './harness.ts';

it('retries physical admission cleanup before registration after a release failure', async () => {
  const fixture = await executionFixture();
  const { h, execution } = fixture;
  let held = false;
  let releases = 0;
  let frees = 0;
  let registrations = 0;
  let reconciliations = 0;
  let capabilityCalls = 0;
  try {
    const { state, group, token } = await heldImplementation(h);
    const { checks } = h.running.application.services.runs;
    const supports = execution.supports.bind(execution);
    execution.supports = async (...args) => {
      expect(held).toBe(false);
      held = true;
      return {
        ...(await supports(...args)),
        async release(options) {
          expect(options).toBeUndefined();
          if (++releases === 1) throw new Error('transient physical release failure');
          expect(held).toBe(true);
          held = false;
          frees++;
        },
      };
    };
    execution.capabilityGap = () => (++capabilityCalls === 1 ? null : 'lost before register');
    execution.register = async () => {
      registrations++;
      throw new Error('must not register');
    };
    execution.reconcile = async () => {
      reconciliations++;
      // Unknown receipt ID cannot release the admission's external lease.
    };
    await checks.request({ token, checkId: 'gate' });
    await until('failed admission release', () => releases === 1);
    expect(held).toBe(true);
    expect(checks.hasActive(state.run.id, group.slug)).toBe(true);
    await checks.stop();
    expect(releases).toBe(2);
    expect(frees).toBe(1);
    expect(held).toBe(false);
    expect(registrations).toBe(0);
    expect(reconciliations).toBe(0);
    expect(fixture.starts).toBe(0);
    expect(checks.hasActive(state.run.id, group.slug)).toBe(false);
    expect(state.verificationReceipts![0]!.status).toBe('interrupted');
    await checks.stop();
    expect(releases).toBe(2);
  } finally {
    await h.close();
  }
});

it.each(['stop', 'lost-registration'] as const)(
  'reconciles shared one-shot protection after %s without double freeing it',
  async (phase) => {
    const { h, execution } = await executionFixture();
    let frees = 0;
    let localCleanups = 0;
    let failed = false;
    const free = () => {
      if (++frees !== 1) throw new Error('external lock freed twice');
    };
    const release: VerificationExecutionAdmission['release'] = async (options) => {
      if (!options?.reconciled) free();
      localCleanups++;
    };
    try {
      const { state, group, token } = await heldImplementation(h);
      const { checks } = h.running.application.services.runs;
      const supports = execution.supports.bind(execution);
      const register = execution.register.bind(execution);
      execution.supports = async (...args) => ({ ...(await supports(...args)), release });
      execution.register = async (...args) => {
        const lease = await register(...args);
        if (phase === 'lost-registration') {
          failed = true;
          throw new Error('registration acknowledgement lost');
        }
        return {
          ...lease,
          async stop() {
            await lease.stop('cancelled');
            failed = true;
            throw new Error('stop acknowledgement lost');
          },
          release,
        };
      };
      execution.reconcile = async () => {
        if (!frees) free();
      };
      await checks.request({ token, checkId: 'gate' });
      if (phase === 'lost-registration') await until('failed ownership channel', () => failed);
      await checks.stop();
      expect(failed).toBe(true);
      expect(frees).toBe(1);
      expect(localCleanups).toBe(1);
      expect(checks.hasActive(state.run.id, group.slug)).toBe(false);
      expect(state.verificationReceipts![0]!.status).toBe('interrupted');
      await checks.stop();
      expect(frees).toBe(1);
      expect(localCleanups).toBe(1);
    } finally {
      await h.close();
    }
  },
  30_000,
);
