import { fork, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type {
  VerificationExecutionAdmission,
  VerificationExecutionLease,
  VerificationExecutionPort,
} from '../../../../src/feature/runs/ports/index.ts';
import { executeVerification } from '../../../../src/feature/runs/services/effects/verification-execution/execute.ts';
import type { VerificationReceiptV1 } from '../../../../src/feature/runs/types/index.ts';
import type { VerificationLogsPort } from '../../../../src/feature/runs/ports/verification/logs.ts';

const fixture = fileURLToPath(new URL('../../../fakes/verification-owner.ts', import.meta.url));
const exec = promisify(execFile);
type Message = { kind: string; pid?: number; identity?: string };

function owner(mode: 'supervisor' | 'daemon', identity: string = randomUUID()) {
  const process = fork(fixture, [mode, identity], {
    env: {},
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const messages: Message[] = [];
  const listeners = new Set<() => void>();
  process.on('message', (value) => {
    messages.push(value as Message);
    for (const notify of listeners) notify();
  });
  const exited = new Promise<void>((resolve) => process.once('exit', () => resolve()));
  const wait = async (kind: string): Promise<Message> => {
    const existing = () => messages.find((one) => one.kind === kind);
    if (existing()) return existing()!;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        listeners.delete(check);
        reject(new Error(`missing ${kind}`));
      }, 5000);
      const check = () => {
        const found = existing();
        if (found) {
          clearTimeout(timer);
          listeners.delete(check);
          resolve(found);
        }
      };
      listeners.add(check);
      check();
    });
  };
  const close = async () => {
    // Only signal the unreaped direct ChildProcess handle. Reported descendant PIDs
    // may already have been recycled; EOF delegates their cleanup to their owner.
    if (process.connected) process.disconnect();
    const timer = setTimeout(() => {
      if (process.exitCode === null && process.signalCode === null) process.kill('SIGKILL');
    }, 1000);
    try {
      await vi.waitFor(
        () => expect(process.exitCode !== null || process.signalCode !== null).toBe(true),
        { timeout: 5000, interval: 20 },
      );
      await exited;
    } finally {
      clearTimeout(timer);
    }
  };
  return { process, messages, identity, exited, wait, close };
}

async function physicallyExited(pid: number) {
  await vi.waitFor(
    async () => {
      // A zombie has exited physically; it cannot execute, but its new parent may not reap yet.
      let state = '';
      try {
        state = (await exec('ps', ['-p', String(pid), '-o', 'stat='])).stdout.trim();
      } catch (error) {
        // Only ps's documented "no selected process" exit proves absence.
        if ((error as { code?: unknown }).code !== 1) throw error;
      }
      expect(state === '' || state.startsWith('Z')).toBe(true);
    },
    { timeout: 5000, interval: 20 },
  );
}

/** Intercept only the executor's distinctive deadline timer. IPC waits, process
 * polling and teardown keep real timers; forks cannot race deadline expiry. */
function controlledDeadline() {
  const delay = 17_234_567;
  let now = Date.now();
  const deadline = now + delay;
  let expire: (() => void) | undefined;
  const realTimeout = globalThis.setTimeout;
  const timer = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) => {
    if (ms !== delay) return realTimeout(callback, ms, ...args);
    expire = () => callback(...args);
    // A real handle lets production clearTimeout work normally. Never run the
    // deadline callback on wall time, and do not keep a failed test alive.
    return realTimeout(() => {}, 2 ** 31 - 1).unref();
  });
  return {
    deadline,
    now: () => now,
    expire() {
      expect(expire).toBeTypeOf('function');
      now = deadline;
      expire!();
    },
    restore: () => timer.mockRestore(),
  };
}

/** Known-child adapter for the test fixture only, no shell or worker-selected argv. */
function supervisedFixture(receiptId: string) {
  const control = owner('supervisor', receiptId);
  const dead = control.wait('dead');
  let lease: VerificationExecutionLease;
  const execution: VerificationExecutionPort = {
    capabilityGap: () => null,
    supports: async () => {
      throw new Error('test passes prebuilt admission');
    },
    register: async (receipt) => {
      expect(receipt.id).toBe(receiptId);
      const registered = await control.wait('registered');
      expect(registered.identity).toBe(receiptId);
      lease = {
        start: async ({ fence, signal }) => {
          await fence();
          signal.throwIfAborted();
          control.process.send('start');
          await dead;
          return { exitCode: null, signal: 'SIGTERM' };
        },
        stop: async () => {
          if (control.process.connected) control.process.send('stop');
          await dead;
          await control.exited;
          const child = control.messages.find((one) => one.kind === 'started');
          if (child?.pid) await physicallyExited(child.pid);
        },
        release: vi.fn(async () => undefined),
      };
      return lease;
    },
    reconcile: async (receipt) => {
      if (receipt.id !== receiptId) throw new Error('unknown owner identity');
      await lease.stop('cancelled');
    },
  };
  return { control, execution, lease: () => lease };
}

describe('fixed cooperative process owner (not arbitrary native containment)', () => {
  it('control pipe EOF stops the known descendant and exits its supervisor', async () => {
    const supervisor = owner('supervisor');
    let descendant: Message | undefined;
    try {
      await supervisor.wait('registered');
      supervisor.process.send('start');
      descendant = await supervisor.wait('started');
      supervisor.process.disconnect();
      await supervisor.exited;
      await physicallyExited(descendant.pid!);
    } finally {
      await supervisor.close();
    }
  });

  it.each(['cancel', 'timeout'] as const)(
    'awaits physical descendant exit on %s',
    async (reason) => {
      // This boundary test observes the process owner, not receipt persistence. Avoid
      // unrelated git/database setup here; persistence is covered by execution tests.
      const receipt = { id: randomUUID(), logRef: randomUUID() } as VerificationReceiptV1;
      const append = vi.fn();
      const fixture = supervisedFixture(receipt.id);
      const abort = new AbortController();
      const clock = controlledDeadline();
      let running: Promise<void> | undefined;
      try {
        const finish = vi.fn(async (_facts: unknown, _losses: readonly string[]) => undefined);
        running = executeVerification({
          process: fixture.execution,
          receipt,
          admission: {
            options: {} as VerificationExecutionAdmission['options'],
            redaction: { secrets: [], redactionSafe: true },
            release: async () => undefined,
          },
          logs: { append } as unknown as VerificationLogsPort,
          deadline: clock.deadline,
          hardOutputBytes: 1024,
          now: clock.now,
          signal: abort.signal,
          fence: async () => {
            expect(fixture.control.messages.some((one) => one.kind === 'registered')).toBe(true);
            expect(fixture.control.messages.some((one) => one.kind === 'started')).toBe(false);
          },
          finish: async (facts, losses) => {
            const child = await fixture.control.wait('started');
            await physicallyExited(child.pid!);
            expect(facts.exitCode).toBeNull();
            expect(facts.timedOut).toBe(reason === 'timeout');
            expect(facts.cancelled).toBe(reason === 'cancel');
            await finish(facts, losses);
          },
        });
        void running.catch(() => undefined); // Observed even if fixture startup fails.
        await fixture.control.wait('started');
        if (reason === 'cancel') abort.abort();
        else clock.expire();
        await running;
        expect(finish).toHaveBeenCalledOnce();
        expect(fixture.lease().release).toHaveBeenCalledOnce();
        await fixture.execution.reconcile(receipt); // same durable identity, idempotent cleanup
        await expect(
          fixture.execution.reconcile({ ...receipt, id: 'foreign-owner' }),
        ).rejects.toThrow('unknown owner');
        expect(append).not.toHaveBeenCalled();
      } finally {
        abort.abort();
        clock.restore();
        await fixture.control.close();
        await running?.catch(() => undefined);
      }
    },
  );

  it('daemon SIGKILL closes the owner pipe and supervisor reaps its descendant', async () => {
    const daemon = owner('daemon');
    let supervisor: Message | undefined;
    let descendant: Message | undefined;
    try {
      supervisor = await daemon.wait('registered');
      daemon.process.send('start');
      descendant = await daemon.wait('started');
      daemon.process.kill('SIGKILL');
      await daemon.exited;
      await physicallyExited(descendant.pid!);
      await physicallyExited(supervisor.pid!);
    } finally {
      await daemon.close();
    }
  });
});
