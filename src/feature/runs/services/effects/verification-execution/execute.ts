import { rejected } from '../../../../../platform/errors/index.ts';
import type {
  VerificationExecutionAdmission,
  VerificationExecutionPort,
  VerificationExit,
  VerificationStopReason,
  VerificationExecutionLease,
} from '../../../ports/verification/execution.ts';
import type { VerificationLogsPort } from '../../../ports/verification/logs.ts';
import type {
  VerificationObservation,
  VerificationReceiptV1,
} from '../../../types/verification/receipt.ts';
import { verificationOutput } from './output.ts';

export interface VerificationExecutionOptions {
  process: VerificationExecutionPort;
  logs: VerificationLogsPort;
  receipt: VerificationReceiptV1;
  admission: VerificationExecutionAdmission;
  deadline: number;
  hardOutputBytes: number;
  signal: AbortSignal;
  now(): number;
  fence(): Promise<void>;
  /** Uses RunVerificationService.finish, preserving its observation-before-seal protocol. */
  finish(facts: VerificationObservation['facts'], losses: readonly string[]): Promise<void>;
  /** Trusted terminalization for a revoked fence, only after physical cleanup proof. */
  interrupted?(): Promise<void>;
  /** Ownership may transfer from the start of register, even without acknowledgement. */
  registering?(): void;
  /** Retain the actual physical lease until its own release has succeeded. */
  acquired?(lease: VerificationExecutionLease): void;
  cleaned?(): void;
  /** Physical release is independent of terminal persistence and is never repeated. */
  released?(): void;
}

/** Registration may fail after the supervisor durably claimed ownership. Never
 * infer absence of a tree from a rejected registration or capability check. */
async function registerExecution(options: VerificationExecutionOptions, signal: AbortSignal) {
  let removeAbort = () => {};
  let registering = false;
  try {
    const gap = options.process.capabilityGap();
    if (gap) throw rejected(`managed verification capability gap: ${gap}`);
    if (
      !Number.isSafeInteger(options.hardOutputBytes) ||
      options.hardOutputBytes < 1 ||
      !Number.isFinite(options.deadline)
    )
      throw rejected('invalid verification execution limits');
    signal.throwIfAborted();
    const cancelled = new Promise<never>((_resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      removeAbort = () => signal.removeEventListener('abort', abort);
      if (signal.aborted) abort();
    });
    options.registering?.();
    registering = true;
    return await Promise.race([
      options.process.register(options.receipt, options.admission, {
        signal,
        deadline: options.deadline,
      }),
      cancelled,
    ]);
  } catch (error) {
    // A failed reconciliation retains the admission and running intent for recovery.
    if (registering) {
      await options.process.reconcile(options.receipt);
      await options.admission.release({ reconciled: true });
    } else await options.admission.release();
    options.released?.();
    await options.interrupted?.();
    options.cleaned?.();
    throw error;
  } finally {
    removeAbort();
  }
}

/** Consumes an already persisted admission; never creates/retries an invocation. */
export async function executeVerification(options: VerificationExecutionOptions): Promise<void> {
  const control = new AbortController();
  let lease: Awaited<ReturnType<typeof registerExecution>> | undefined;
  let reason: VerificationStopReason | undefined;
  let cleanup: Promise<void> | undefined;
  const stop = (next: VerificationStopReason) => {
    if (!lease) return Promise.resolve();
    const owned = lease;
    cleanup ??= Promise.resolve().then(() => owned.stop(next));
    // A rejection is still awaited below; observe it now while start is draining.
    void cleanup.catch(() => undefined);
    return cleanup;
  };
  const interrupt = (next: VerificationStopReason) => {
    reason ??= next;
    control.abort();
    void stop(reason);
  };
  const cancel = () => interrupt('cancelled');
  options.signal.addEventListener('abort', cancel, { once: true });
  if (options.signal.aborted) cancel();
  const remaining = options.deadline - options.now();
  if (remaining <= 0) interrupt('timeout');
  const timer = setTimeout(
    () => interrupt('timeout'),
    Math.max(0, Math.min(remaining, 2 ** 31 - 1)),
  );
  try {
    lease = await registerExecution(options, control.signal);
    options.acquired?.(lease);
  } catch (error) {
    clearTimeout(timer);
    options.signal.removeEventListener('abort', cancel);
    throw error;
  }
  const output = verificationOutput(
    options.logs,
    options.receipt.logRef,
    options.hardOutputBytes,
    interrupt,
  );
  let exit: VerificationExit = { exitCode: null, signal: null };
  let endedAt: number | undefined;
  try {
    // Registration can finish after the deadline before the timer gets a turn.
    if (options.now() >= options.deadline) interrupt('timeout');
    if (!control.signal.aborted) {
      exit = await lease.start({
        signal: control.signal,
        fence: async () => {
          control.signal.throwIfAborted();
          await options.fence();
          if (options.now() >= options.deadline) interrupt('timeout');
          control.signal.throwIfAborted();
        },
        output: (stream, bytes) => output.append(stream, bytes),
      });
      // Observe the clock here: the deadline's timer may not have had a turn yet.
      endedAt = options.now();
      if (endedAt >= options.deadline) interrupt('timeout');
    }
  } catch {
    // A lost exit or a failed spawn is not exit code zero. Cleanup proves absence.
    output.losses.add('stream-loss');
  } finally {
    endedAt ??= options.now();
    clearTimeout(timer);
    options.signal.removeEventListener('abort', cancel);
    // Always reconcile descendants, including detached children after their parent exits.
    // Rejection intentionally retains the lease; no terminal success or budget release.
    await stop(reason ?? 'cancelled');
  }
  await finishExecution(options, lease, exit, reason, [...output.losses], endedAt);
}

async function finishExecution(
  options: VerificationExecutionOptions,
  lease: VerificationExecutionLease,
  exit: VerificationExit,
  reason: VerificationStopReason | undefined,
  losses: readonly string[],
  endedAt: number,
): Promise<void> {
  try {
    await options.finish(
      {
        eventId: `execution:${options.receipt.id}`,
        endedAt,
        exitCode: exit.exitCode,
        signal: exit.signal,
        timedOut: reason === 'timeout',
        cancelled: reason === 'cancelled' || reason === 'overflow' || reason === 'stream-loss',
      },
      losses,
    );
  } catch (error) {
    if (!options.interrupted) throw error;
    await options.interrupted();
  } finally {
    await lease.release();
    options.released?.();
  }
}
