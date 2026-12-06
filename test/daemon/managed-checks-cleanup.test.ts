import { expect, it } from 'vitest';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation } from './managed-checks-helpers.ts';
import { until } from './harness.ts';

it('retains failed cleanup ownership and retries reconciliation before releasing admission', async () => {
  const fixture = await executionFixture();
  const { h, execution } = fixture;
  try {
    const { state, group, token } = await heldImplementation(h);
    const checks = h.running.application.services.runs.checks;
    const register = execution.register.bind(execution);
    const supports = execution.supports.bind(execution);
    let released = 0;
    execution.supports = async (...args) => {
      const admission = await supports(...args);
      return {
        ...admission,
        async release() {
          released += 1;
        },
      };
    };
    execution.register = async (...args) => {
      const lease = await register(...args);
      return {
        ...lease,
        async release() {
          released += 1;
          await lease.release();
        },
        async stop() {
          throw new Error('owner unavailable');
        },
      };
    };
    execution.reconcile = async () => {
      throw new Error('reconciliation unavailable');
    };
    await checks.request({ token, checkId: 'gate' });
    await until('check starts', () => fixture.starts === 1);
    await expect(checks.stop()).rejects.toThrow('managed check cleanup failed');
    expect(checks.hasActive(state.run.id, group.slug)).toBe(true);
    expect(state.verificationReceipts![0]!.completion).toBeNull();
    expect(released).toBe(0);
    execution.reconcile = async () => {};
    await checks.stop();
    expect(checks.hasActive(state.run.id, group.slug)).toBe(false);
    expect(released).toBe(1);
    expect(state.verificationReceipts![0]!.status).toBe('interrupted');
  } finally {
    await h.close();
  }
}, 30_000);

it('retains a cached request admission when release fails without creating another process', async () => {
  const fixture = await executionFixture();
  const { h, execution } = fixture;
  try {
    const { state, group, token } = await heldImplementation(h);
    const { checks } = h.running.application.services.runs;
    await checks.request({ token, checkId: 'gate' });
    await fixture.finish(0, 1);
    await until('original lease released', () => fixture.releases === 1);
    const supports = execution.supports.bind(execution);
    let denied = true;
    execution.supports = async (...args) => {
      const admission = await supports(...args);
      return {
        ...admission,
        async release() {
          if (denied) throw new Error('cached release unavailable');
        },
      };
    };
    await expect(checks.request({ token, checkId: 'gate' })).rejects.toThrow(
      'cached release unavailable',
    );
    expect(checks.hasActive(state.run.id, group.slug)).toBe(true);
    expect(fixture.starts).toBe(1);
    denied = false;
    await checks.stop();
    expect(checks.hasActive(state.run.id, group.slug)).toBe(false);
    expect(fixture.starts).toBe(1);
    expect(fixture.reconciled).toEqual([]);
  } finally {
    await h.close();
  }
}, 30_000);

it('a release failure after terminal persistence remains owned until reconciliation succeeds', async () => {
  const fixture = await executionFixture();
  const { h, execution } = fixture;
  try {
    const { state, group, token } = await heldImplementation(h);
    const { checks } = h.running.application.services.runs;
    const register = execution.register.bind(execution);
    let releaseFailed = false;
    let unavailable = true;
    let leaseReleases = 0;
    execution.register = async (...args) => {
      const lease = await register(...args);
      return {
        ...lease,
        async release() {
          leaseReleases++;
          releaseFailed = true;
          if (unavailable) throw new Error('release unavailable');
          await lease.release();
        },
      };
    };
    const receipt = await checks.request({ token, checkId: 'gate' });
    await fixture.finish(0, 1);
    await until('release failure after terminal', () => releaseFailed);
    expect(state.verificationReceipts![0]!.completion?.exitCode).toBe(1);
    expect(checks.hasActive(state.run.id, group.slug)).toBe(true);
    await expect(checks.stop()).rejects.toThrow('managed check cleanup failed');
    expect(checks.hasActive(state.run.id, group.slug)).toBe(true);
    unavailable = false;
    await checks.stop();
    expect(fixture.reconciled).toEqual([receipt.receiptId, receipt.receiptId]);
    expect(leaseReleases).toBe(3);
    expect(fixture.releases).toBe(1);
    expect(checks.hasActive(state.run.id, group.slug)).toBe(false);
  } finally {
    await h.close();
  }
}, 30_000);

it('a different group check does not invalidate the handoff evidence of an independent worktree', async () => {
  const fixture = await executionFixture();
  const { h } = fixture;
  try {
    const { state, tokens, attempt } = await heldImplementation(h, 2);
    const { checks } = h.running.application.services.runs;
    const first = await checks.request({ token: tokens[0]!, checkId: 'gate' });
    await fixture.finish(0, 0);
    await until('first group check finished', () =>
      Boolean(state.verificationReceipts?.[0]?.completion),
    );
    await checks.request({ token: tokens[1]!, checkId: 'gate' });
    await until('second group check running', () => fixture.starts === 2);
    expect(
      (await checks.status({ token: tokens[0]!, receiptId: first.receiptId })).freshness.status,
    ).toBe('fresh');
    await h.call('report', {
      token: tokens[0]!,
      verdict: 'done',
      summary: 'Independent group final',
      feedback: null,
      questions: null,
      implementation: { files: [], resolutions: [], checks: [{ receiptId: first.receiptId }] },
    });
    expect(attempt.report?.verdict).toBe('done');
  } finally {
    await h.close();
  }
}, 30_000);

it('pending admission cannot deadlock status behind its exclusive input lease', async () => {
  const fixture = await executionFixture();
  const { h, execution, inputs } = fixture;
  let resume!: () => void;
  try {
    const { state, group, token } = await heldImplementation(h);
    const checks = h.running.application.services.runs.checks;
    const first = await checks.request({ token, checkId: 'gate' });
    await fixture.finish(0, 1);
    await until('terminal first check', () => Boolean(state.verificationReceipts![0]?.completion));
    const supports = execution.supports.bind(execution);
    const acquire = inputs.acquire.bind(inputs);
    let held = false;
    const waiters: (() => void)[] = [];
    const lock = async () => {
      if (held) await new Promise<void>((resolve) => waiters.push(resolve));
      held = true;
      return () => {
        held = false;
        waiters.shift()?.();
      };
    };
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    execution.supports = async (...args) => {
      const release = await lock();
      await paused;
      const admission = await supports(...args);
      return {
        ...admission,
        async release() {
          release();
          await admission.release();
        },
      };
    };
    inputs.acquire = async (...args) => {
      const release = await lock();
      const lease = await acquire(...args);
      return {
        ...lease,
        async release() {
          release();
          await lease.release();
        },
      };
    };
    const pending = checks.request({ token, checkId: 'gate' });
    await until('admission holds exclusive lease', () => held);
    expect(checks.hasActive(state.run.id, group.slug)).toBe(true);
    const status = await checks.status({ token, receiptId: first.receiptId });
    expect(status.status).toBe('failed');
    resume();
    expect((await pending).receiptId).toBe(first.receiptId);
    expect(held).toBe(false);
  } finally {
    resume?.();
    await h.close();
  }
}, 30_000);
