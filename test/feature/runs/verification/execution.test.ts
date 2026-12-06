import { describe, expect, it, vi } from 'vitest';
import type {
  VerificationExecutionAdmission,
  VerificationExecutionLease,
  VerificationExecutionPort,
} from '../../../../src/feature/runs/ports/verification/execution.ts';
import {
  executeVerification,
  type VerificationExecutionOptions,
} from '../../../../src/feature/runs/services/effects/verification-execution/execute.ts';
import { unavailableVerificationExecution } from '../../../../src/app/verification/execution.ts';
import { serviceHarness } from './service-harness.ts';
import { verificationLogScope } from '../../../../src/feature/runs/services/verification/context.ts';
import { recoverVerificationExecution } from '../../../../src/feature/runs/services/effects/verification-execution/recover.ts';
import { fakeVerificationExecution } from '../../../fakes/verification-execution.ts';

/** Deliberately not an OS adapter: models supervisor ownership and protected handoff. */
async function harness() {
  const h = await serviceHarness();
  await h.service.begin(h.request, h.options, { secrets: ['split-secret'], redactionSafe: true });
  const receipt = h.state.verificationReceipts![0]!;
  const admission: VerificationExecutionAdmission = {
    options: h.options,
    redaction: { secrets: ['split-secret'], redactionSafe: true },
    release: vi.fn(async () => undefined),
  };
  const lease: VerificationExecutionLease = {
    start: vi.fn(async ({ fence }) => {
      await fence();
      return { exitCode: 0, signal: null };
    }),
    stop: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
  };
  const process: VerificationExecutionPort = {
    capabilityGap: () => null,
    supports: vi.fn(async () => admission),
    register: vi.fn(async () => lease),
    reconcile: vi.fn(async () => undefined),
  };
  const abort = new AbortController();
  const options: VerificationExecutionOptions = {
    process,
    admission,
    logs: h.logs,
    receipt,
    deadline: Date.now() + 60_000,
    hardOutputBytes: 1024 * 1024,
    signal: abort.signal,
    now: Date.now,
    fence: vi.fn(async () => undefined),
    finish: vi.fn(async () => undefined),
  };
  return { h, lease, options, abort };
}

describe('protected managed verification execution effect', () => {
  it.each(['registration', 'capability', 'limits'] as const)(
    'reconciles failed %s before releasing admission and interrupting durable intent',
    async (failure) => {
      const { h, options, lease } = await harness();
      try {
        const order: string[] = [];
        let held = true;
        options.receipt.managed = { key: 'test-admission', deadline: options.deadline, ordinal: 1 };
        h.store.runs.saveRun(h.state);
        options.process.register = vi.fn(async () => {
          throw new Error('registration failed');
        });
        if (failure === 'capability') options.process.capabilityGap = () => 'became unavailable';
        if (failure === 'limits') options.hardOutputBytes = 0;
        options.process.reconcile = vi.fn(async (receipt) => {
          expect(receipt.id).toBe(options.receipt.id);
          expect(held).toBe(true);
          order.push('proved-dead');
        });
        options.admission.release = vi.fn(async () => {
          held = false;
          order.push('released');
        });
        options.interrupted = vi.fn(async () => {
          order.push('interrupted');
          await h.service.interrupt(h.state.run.id, options.receipt.id);
        });
        await expect(executeVerification(options)).rejects.toThrow();
        expect(order).toEqual(
          failure === 'registration'
            ? ['proved-dead', 'released', 'interrupted']
            : ['released', 'interrupted'],
        );
        expect(options.admission.release).toHaveBeenCalledWith(
          ...(failure === 'registration' ? [{ reconciled: true }] : []),
        );
        expect(held).toBe(false);
        expect(h.state.verificationReceipts![0]!.status).toBe('interrupted');
        expect(h.store.runs.loadRun(h.state.run.id)!.verificationReceipts![0]!.status).toBe(
          'interrupted',
        );
        expect(lease.start).not.toHaveBeenCalled();
        expect(options.finish).not.toHaveBeenCalled();
        expect(options.process.register).toHaveBeenCalledTimes(failure === 'registration' ? 1 : 0);
      } finally {
        await h.close();
      }
    },
  );

  it('retains admission and durable running intent when failed registration cannot be reconciled', async () => {
    const { h, options, lease } = await harness();
    try {
      options.process.register = async () => {
        throw new Error('registration response lost');
      };
      options.process.reconcile = async () => {
        throw new Error('owner still live');
      };
      options.interrupted = vi.fn(async () => undefined);
      await expect(executeVerification(options)).rejects.toThrow('owner still live');
      expect(options.admission.release).not.toHaveBeenCalled();
      expect(options.interrupted).not.toHaveBeenCalled();
      expect(options.finish).not.toHaveBeenCalled();
      expect(lease.start).not.toHaveBeenCalled();
      expect(h.state.verificationReceipts![0]!.status).toBe('running');
    } finally {
      await h.close();
    }
  });

  it('keeps failed admission release retryable without terminalizing registration failure', async () => {
    const { h, options } = await harness();
    try {
      options.process.register = async () => {
        throw new Error('lost acknowledgement');
      };
      options.admission.release = async () => {
        throw new Error('release failed');
      };
      options.interrupted = vi.fn(async () => undefined);
      await expect(executeVerification(options)).rejects.toThrow('release failed');
      expect(options.process.reconcile).toHaveBeenCalledOnce();
      expect(options.interrupted).not.toHaveBeenCalled();
      expect(options.finish).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  it('rechecks the deadline after registration even before its timer runs', async () => {
    const { h, options, lease } = await harness();
    try {
      let now = Date.now();
      options.now = () => now;
      options.deadline = now + 1000;
      options.process.register = async () => {
        now += 1001;
        return lease;
      };
      await executeVerification(options);
      expect(lease.start).not.toHaveBeenCalled();
      expect(lease.stop).toHaveBeenCalledOnce();
      expect(options.finish).toHaveBeenCalledWith(
        expect.objectContaining({ timedOut: true, exitCode: null }),
        [],
      );
    } finally {
      await h.close();
    }
  });

  it('marks an exit observed after deadline timed out even before the timer runs', async () => {
    const { h, options, lease } = await harness();
    try {
      let now = Date.now();
      options.now = () => now;
      options.deadline = now + 1000;
      lease.start = async ({ fence }) => {
        await fence();
        now = options.deadline + 1;
        return { exitCode: 0, signal: null };
      };
      await executeVerification(options);
      expect(options.finish).toHaveBeenCalledWith(
        expect.objectContaining({ exitCode: 0, timedOut: true, endedAt: now }),
        [],
      );
      expect(lease.stop).toHaveBeenCalledWith('timeout');
    } finally {
      await h.close();
    }
  });

  it('rechecks the deadline after an awaited fence before permitting executable bytes', async () => {
    const { h, options, lease } = await harness();
    try {
      let now = Date.now();
      options.now = () => now;
      options.deadline = now + 1000;
      let executed = false;
      options.fence = async () => {
        now += 1001;
      };
      lease.start = async ({ fence }) => {
        await fence();
        executed = true;
        return { exitCode: 0, signal: null };
      };
      await executeVerification(options);
      expect(executed).toBe(false);
      expect(lease.stop).toHaveBeenCalledOnce();
      expect(options.finish).toHaveBeenCalledWith(
        expect.objectContaining({ timedOut: true, exitCode: null }),
        ['stream-loss'],
      );
    } finally {
      await h.close();
    }
  });

  it('cancels a cooperative supervisor and descendant before persisting interruption', async () => {
    const { h, options, abort } = await harness();
    try {
      let entered!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let childAlive = false;
      const fake = fakeVerificationExecution({
        inputs: h.options,
        script: async ({ signal }) => {
          childAlive = true;
          entered();
          await new Promise<void>((resolve) =>
            signal.addEventListener(
              'abort',
              () => {
                childAlive = false;
                resolve();
              },
              { once: true },
            ),
          );
          return { exitCode: null, signal: 'SIGTERM' };
        },
      });
      options.process = fake.executor;
      options.finish = async (facts) => {
        expect(childAlive).toBe(false);
        expect(facts.cancelled).toBe(true);
      };
      const running = executeVerification(options);
      await started;
      abort.abort();
      await running;
      expect(fake.calls).toEqual({
        registered: 1,
        started: 1,
        stopped: 1,
        released: 1,
        reconciled: 0,
      });
    } finally {
      await h.close();
    }
  });

  it('reconciles durable ownership before interrupting a recovered intent, never respawning', async () => {
    const { h, options } = await harness();
    try {
      const order: string[] = [];
      options.process.reconcile = async () => {
        order.push('dead');
      };
      options.finish = async (facts, losses) => {
        order.push('persist');
        expect(facts.exitCode).toBeNull();
        expect(facts.cancelled).toBe(true);
        expect(losses).toEqual(['stream-loss']);
      };
      await recoverVerificationExecution(options);
      expect(order).toEqual(['dead', 'persist']);
      expect(options.process.register).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  it('does not close or release a recovered intent when the owner cannot prove tree death', async () => {
    const { h, options } = await harness();
    try {
      options.process.reconcile = async () => {
        throw new Error('cannot prove death');
      };
      await expect(recoverVerificationExecution(options)).rejects.toThrow('cannot prove death');
      expect(options.finish).not.toHaveBeenCalled();
      expect(options.process.register).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  it('physically frees protection acquired by supports when deadline expires before register', async () => {
    const { h, options, lease } = await harness();
    try {
      let held = false;
      let frees = 0;
      const owners = new Set<string>();
      options.process.supports = async () => {
        if (held) throw new Error('protection unavailable');
        held = true;
        return {
          ...options.admission,
          async release(control) {
            if (!control?.reconciled) {
              expect(held).toBe(true);
              held = false;
              frees++;
            }
          },
        };
      };
      options.process.register = vi.fn(async (receipt) => {
        owners.add(receipt.id);
        return lease;
      });
      options.process.reconcile = vi.fn(async (receipt) => {
        // Before register, a receipt is unknown to the external supervisor.
        if (owners.delete(receipt.id)) held = false;
      });
      const acquire = () =>
        options.process.supports(
          h.state,
          h.state.groups[0]!,
          h.attempt,
          h.attempt.input.review!.verification!.checks[0]!,
          { signal: options.signal, deadline: options.now() + 1000 },
        );
      options.admission = await acquire();
      options.deadline = options.now() - 1;
      options.interrupted = vi.fn(async () => undefined);
      await expect(executeVerification(options)).rejects.toThrow();
      expect(lease.start).not.toHaveBeenCalled();
      expect(options.process.register).not.toHaveBeenCalled();
      expect(options.process.reconcile).not.toHaveBeenCalled();
      expect(options.interrupted).toHaveBeenCalledOnce();
      expect(held).toBe(false);
      expect(frees).toBe(1);
      const next = await acquire();
      expect(held).toBe(true);
      await next.release();
      expect(frees).toBe(2);
    } finally {
      await h.close();
    }
  });

  it.each(['registration', 'fence'] as const)(
    'rejects executable handoff when %s crosses deadline before the timer runs',
    async (phase) => {
      const { h, options, lease } = await harness();
      try {
        let now = Date.now();
        options.now = () => now;
        options.deadline = now + 60_000;
        let executed = false;
        options.process.register = vi.fn(async () => {
          if (phase === 'registration') now = options.deadline;
          return lease;
        });
        options.fence = vi.fn(async () => {
          if (phase === 'fence') now = options.deadline;
        });
        lease.start = vi.fn(async ({ fence }) => {
          await fence();
          executed = true;
          return { exitCode: 0, signal: null };
        });
        await executeVerification(options);
        expect(executed).toBe(false);
        expect(lease.start).toHaveBeenCalledTimes(phase === 'registration' ? 0 : 1);
        expect(lease.stop).toHaveBeenCalledOnce();
        expect(lease.release).toHaveBeenCalledOnce();
        expect(options.finish).toHaveBeenCalledWith(
          expect.objectContaining({ timedOut: true, exitCode: null }),
          phase === 'fence' ? ['stream-loss'] : [],
        );
      } finally {
        await h.close();
      }
    },
  );

  it('persists only cleaned stream bytes when a secret spans producer chunks', async () => {
    const { h, options, lease } = await harness();
    try {
      lease.start = async ({ fence, output }) => {
        await fence();
        await output('stdout', Buffer.from('prefix split-'));
        await output('stdout', Buffer.from('secret suffix'));
        await output('stderr', Buffer.from('split-se'));
        await output('stderr', Buffer.from('cret'));
        return { exitCode: 0, signal: null };
      };
      options.finish = (facts, losses) =>
        h.service.finish(h.state.run.id, options.receipt.id, facts, h.options, losses);
      await executeVerification(options);
      const receipt = h.state.verificationReceipts![0]!;
      const scope = verificationLogScope(receipt);
      for (const stream of ['stdout', 'stderr'] as const) {
        const page = await h.logs.page('system', scope, receipt.logRef, stream, 0, 1024);
        const text = Buffer.from(page.base64, 'base64').toString();
        expect(text).not.toContain('split-secret');
        expect(text).toContain('[REDACTED]');
        expect(page.complete).toBe(true);
      }
    } finally {
      await h.close();
    }
  });

  it('applies backpressure to a large producer with a deliberately blocked sink', async () => {
    const { h, options, lease } = await harness();
    try {
      let unblock!: () => void;
      const blocked = new Promise<void>((resolve) => {
        unblock = resolve;
      });
      let entered!: () => void;
      const first = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let produced = 0;
      let stored = 0;
      vi.spyOn(h.logs, 'append').mockImplementation(async (_ref, _stream, bytes) => {
        if (!stored) {
          entered();
          await blocked;
        }
        stored += bytes.byteLength;
      });
      options.hardOutputBytes = 4 * 1024 * 1024;
      lease.start = async ({ output }) => {
        const chunk = new Uint8Array(64 * 1024);
        for (let i = 0; i < 64; i++) {
          produced++;
          await output('stdout', chunk);
        }
        return { exitCode: 0, signal: null };
      };
      const running = executeVerification(options);
      await first;
      expect(produced).toBe(1);
      unblock();
      await running;
      expect(stored).toBe(4 * 1024 * 1024);
      expect(options.finish).toHaveBeenCalledWith(expect.objectContaining({ exitCode: 0 }), []);
    } finally {
      await h.close();
    }
  });

  it('refuses native capability gap before registration or spawn', async () => {
    const { h, options } = await harness();
    try {
      options.process = unavailableVerificationExecution();
      const register = vi.spyOn(options.process, 'register');
      await expect(executeVerification(options)).rejects.toThrow('capability gap');
      expect(register).not.toHaveBeenCalled();
      expect(options.finish).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  it('checks the fence in the protected handoff and awaits physical cleanup before finish', async () => {
    const { h, options, lease } = await harness();
    try {
      const order: string[] = [];
      options.fence = async () => {
        order.push('fence');
      };
      lease.stop = async () => {
        order.push('tree-dead');
      };
      options.finish = async (facts) => {
        order.push('persist');
        expect(facts.exitCode).toBe(0);
      };
      lease.release = async () => {
        order.push('release');
      };
      await executeVerification(options);
      expect(order).toEqual(['fence', 'tree-dead', 'persist', 'release']);
    } finally {
      await h.close();
    }
  });

  it('does not start a revoked admission and never invents exit code zero', async () => {
    const { h, options, lease, abort } = await harness();
    try {
      abort.abort();
      await expect(executeVerification(options)).rejects.toThrow();
      expect(lease.start).not.toHaveBeenCalled();
      expect(options.process.register).not.toHaveBeenCalled();
      expect(options.process.reconcile).not.toHaveBeenCalled();
      expect(options.finish).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  it('failed spawn still requires cleanup and cannot create a successful observation', async () => {
    const { h, options, lease } = await harness();
    try {
      lease.start = async () => {
        throw new Error('spawn failed');
      };
      await executeVerification(options);
      expect(lease.stop).toHaveBeenCalledOnce();
      expect(options.finish).toHaveBeenCalledWith(expect.objectContaining({ exitCode: null }), [
        'stream-loss',
      ]);
    } finally {
      await h.close();
    }
  });

  it('retains the lease and running intent when physical cleanup cannot be proved', async () => {
    const { h, options, lease } = await harness();
    try {
      lease.stop = async () => {
        throw new Error('owner unavailable');
      };
      await expect(executeVerification(options)).rejects.toThrow('owner unavailable');
      expect(options.finish).not.toHaveBeenCalled();
      expect(lease.release).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  it('releases a dead tree even if terminal persistence fails, with no replayed spawn', async () => {
    const { h, options, lease } = await harness();
    try {
      options.finish = async () => {
        throw new Error('persistence failed');
      };
      await expect(executeVerification(options)).rejects.toThrow('persistence failed');
      expect(lease.release).toHaveBeenCalledOnce();
      expect(lease.start).toHaveBeenCalledOnce();
    } finally {
      await h.close();
    }
  });

  it('streams with backpressure and stops on overflow without retaining raw output', async () => {
    const { h, options, lease } = await harness();
    try {
      const append = vi.spyOn(h.logs, 'append');
      options.hardOutputBytes = 10;
      lease.start = async ({ fence, output, signal }) => {
        await fence();
        await output('stdout', Buffer.from('12345678'));
        await output('stderr', Buffer.from('abcdef'));
        expect(signal.aborted).toBe(true);
        await output('stdout', Buffer.from('discarded'));
        return { exitCode: null, signal: 'SIGTERM' };
      };
      await executeVerification(options);
      expect(append.mock.calls.map((call) => Buffer.from(call[2]).toString())).toEqual([
        '12345678',
        'ab',
      ]);
      expect(options.finish).toHaveBeenCalledWith(expect.objectContaining({ cancelled: true }), [
        'overflow',
      ]);
    } finally {
      await h.close();
    }
  });

  it('stops a producer when log storage fails and seals loss rather than leaking diagnostics', async () => {
    const { h, options, lease } = await harness();
    try {
      vi.spyOn(h.logs, 'append').mockRejectedValue(new Error('secret storage path'));
      lease.start = async ({ output, signal }) => {
        await output('stderr', Buffer.from('bytes'));
        expect(signal.aborted).toBe(true);
        return { exitCode: null, signal: null };
      };
      await executeVerification(options);
      expect(options.finish).toHaveBeenCalledWith(expect.objectContaining({ cancelled: true }), [
        'stream-loss',
      ]);
    } finally {
      await h.close();
    }
  });

  it.each(['cancel', 'timeout'] as const)(
    'bounds a stalled registration on %s and fences ownership before releasing inputs',
    async (reason) => {
      const { h, options, abort, lease } = await harness();
      try {
        let entered!: () => void;
        const registered = new Promise<void>((resolve) => {
          entered = resolve;
        });
        let registrationSignal: AbortSignal | undefined;
        options.process.register = vi.fn(async (_receipt, _admission, control) => {
          registrationSignal = control.signal;
          expect(control.deadline).toBe(options.deadline);
          entered();
          return new Promise<VerificationExecutionLease>(() => {}); // Lost acknowledgement.
        });
        const order: string[] = [];
        options.process.reconcile = async () => {
          expect(registrationSignal?.aborted).toBe(true);
          order.push('fenced-and-dead');
        };
        options.admission.release = async () => {
          order.push('released');
        };
        options.interrupted = async () => {
          order.push('interrupted');
        };
        if (reason === 'timeout') options.deadline = Date.now() + 30;
        const running = executeVerification(options);
        const result = expect(running).rejects.toThrow();
        await registered;
        if (reason === 'cancel') abort.abort();
        await result;
        expect(order).toEqual(['fenced-and-dead', 'released', 'interrupted']);
        expect(lease.start).not.toHaveBeenCalled();
        expect(options.finish).not.toHaveBeenCalled();
      } finally {
        await h.close();
      }
    },
  );
});
