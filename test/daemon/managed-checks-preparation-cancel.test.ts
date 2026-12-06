import { expect, it, vi } from 'vitest';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation } from './managed-checks-helpers.ts';
import { until } from './harness.ts';

it.each(['stop', 'deadline'] as const)(
  'does not reserve or register after %s while creating the output log',
  async (mode) => {
    const fixture = await executionFixture();
    const { h } = fixture;
    let resume!: () => void;
    let timer: ReturnType<typeof vi.spyOn> | undefined;
    try {
      const { state, group, token } = await heldImplementation(h);
      const { checks } = h.running.application.services.runs;
      const logs = h.running.application.services.verificationLogs;
      const begin = logs.begin.bind(logs);
      let entered = false;
      const blocked = new Promise<void>((resolve) => {
        resume = resolve;
      });
      const spy = vi.spyOn(logs, 'begin').mockImplementation(async (...args) => {
        entered = true;
        await blocked;
        return begin(...args);
      });
      let expire!: () => void;
      if (mode === 'deadline') {
        const original = globalThis.setTimeout;
        timer = vi
          .spyOn(globalThis, 'setTimeout')
          .mockImplementation((callback, delay, ...args) => {
            if (delay === 30_000) {
              expire = () => callback(...args);
              return original(() => {}, 2 ** 31 - 1).unref();
            }
            return original(callback, delay, ...args);
          });
      }
      const pending = checks.request({ token, checkId: 'gate' });
      const denied = expect(pending).rejects.toThrow();
      await until('output creation blocked', () => entered);
      const stop = mode === 'stop' ? checks.stop() : undefined;
      if (mode === 'deadline') expire();
      resume();
      await denied;
      await stop;
      spy.mockRestore();
      expect(state.verificationReceipts ?? []).toEqual([]);
      expect(fixture.starts).toBe(0);
      expect(checks.hasActive(state.run.id, group.slug)).toBe(false);
    } finally {
      resume?.();
      timer?.mockRestore();
      await h.close();
    }
  },
  30_000,
);

it('shutdown cancels a running check before draining preparation waiting for its lock', async () => {
  const fixture = await executionFixture();
  const { h, execution } = fixture;
  try {
    const { state, group, token } = await heldImplementation(h);
    const { checks } = h.running.application.services.runs;
    const supports = execution.supports.bind(execution);
    const register = execution.register.bind(execution);
    // The second preparation can settle only when the first tree actually stops.
    // No test-side unlock is used to let shutdown make progress.
    let unlock!: () => void;
    const lock = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    execution.register = async (...args) => {
      const lease = await register(...args);
      return {
        ...lease,
        async stop(reason) {
          await lease.stop(reason);
          unlock();
        },
      };
    };
    await checks.request({ token, checkId: 'gate' });
    await until('first check running', () => fixture.starts === 1);
    let entered = false;
    execution.supports = async (...args) => {
      entered = true;
      await lock;
      return supports(...args);
    };
    const pending = checks.request({ token, checkId: 'gate' });
    const denied = expect(pending).rejects.toThrow();
    await until('second preparation waiting', () => entered);
    const stopped = checks.stop();
    await until('active check aborted without preparation completing', () => fixture.aborts === 1);
    await denied;
    await stopped;
    execution.register = register;
    expect(checks.hasActive(state.run.id, group.slug)).toBe(false);
    expect(fixture.starts).toBe(1);
  } finally {
    await h.close();
  }
}, 30_000);
