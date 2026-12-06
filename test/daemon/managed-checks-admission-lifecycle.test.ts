import { expect, it } from 'vitest';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation } from './managed-checks-helpers.ts';
import { until } from './harness.ts';

it('cleaned registration failure clears busy and permits a fresh check and handoff', async () => {
  const fixture = await executionFixture();
  const { h, execution } = fixture;
  try {
    const { state, group, token, attempt } = await heldImplementation(h);
    const { checks } = h.running.application.services.runs;
    const register = execution.register.bind(execution);
    execution.register = async () => {
      throw new Error('registration failed');
    };
    const first = await checks.request({ token, checkId: 'gate' });
    await until(
      'registration cleanup clears busy',
      () => !checks.hasActive(state.run.id, group.slug),
    );
    expect(state.verificationReceipts![0]!.status).toBe('interrupted');
    expect(fixture.starts).toBe(0);
    execution.register = register;
    const next = await checks.request({
      token,
      checkId: 'gate',
      rerun: {
        previousId: first.receiptId,
        reason: 'external registration service restored',
      },
    });
    await fixture.finish(0, 0);
    await until('new execution cleanup', () => !checks.hasActive(state.run.id, group.slug));
    await h.call('report', {
      token,
      verdict: 'done',
      summary: 'fresh final',
      feedback: null,
      questions: null,
      implementation: { files: [], resolutions: [], checks: [{ receiptId: next.receiptId }] },
    });
    expect(attempt.report?.verdict).toBe('done');
  } finally {
    await h.close();
  }
}, 30_000);

it('shutdown aborts and drains pending preparation and reports its release failure', async () => {
  const fixture = await executionFixture();
  const { h, execution } = fixture;
  let resume!: () => void;
  let unavailable = true;
  try {
    const { state, group, token } = await heldImplementation(h);
    const { checks } = h.running.application.services.runs;
    const supports = execution.supports.bind(execution);
    let entered = false;
    let signal: AbortSignal | undefined;
    const blocked = new Promise<void>((resolve) => {
      resume = resolve;
    });
    execution.supports = async (...args) => {
      entered = true;
      signal = args[4].signal;
      await blocked;
      const admission = await supports(...args);
      return {
        ...admission,
        async release() {
          if (unavailable) throw new Error('late release failed');
          await admission.release();
        },
      };
    };
    const request = checks.request({ token, checkId: 'gate' });
    const refused = expect(request).rejects.toThrow('late release failed');
    await until('preparation entered', () => entered);
    let stopped = false;
    const stop = checks.stop().finally(() => {
      stopped = true;
    });
    const failedStop = expect(stop).rejects.toThrow('managed check cleanup failed');
    await Promise.resolve();
    expect(signal?.aborted).toBe(true);
    expect(stopped).toBe(false);
    await expect(checks.request({ token, checkId: 'gate' })).rejects.toThrow('closed');
    resume();
    await refused;
    await failedStop;
    expect(checks.hasActive(state.run.id, group.slug)).toBe(true);
    expect(state.verificationReceipts ?? []).toEqual([]);
    expect(fixture.starts).toBe(0);
    unavailable = false;
    await checks.stop();
    expect(checks.hasActive(state.run.id, group.slug)).toBe(false);
  } finally {
    resume?.();
    unavailable = false;
    await h.close();
  }
}, 30_000);
