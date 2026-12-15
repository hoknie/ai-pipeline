import type { VerificationLogStream } from '../../types/verification/logs.ts';
import type {
  VerificationReceiptV1,
  VerificationObservation,
} from '../../types/verification/receipt.ts';
import type { Attempt, Group, RunState } from '../../types/index.ts';
import type { VerificationInputOptions } from '../../types/verification/input-options.ts';
import type { VerificationPolicyV1 } from '../../../swarm-config/types/index.ts';

export interface VerificationExecutionAdmission {
  /** Exact argv/cwd permissions and minimal env checked in the executor's actual context.
   * Acquired protection remains held through registration and execution; no copy-then-hash race. */
  options: VerificationInputOptions;
  redaction: { secrets: readonly string[]; redactionSafe: boolean };
  /** Release unused admission (cache hit/refused reservation), never a live execution.
   * With reconciled:true dispose only local resources: durable reconciliation has
   * already freed external protection, including a lost registration acknowledgement. */
  release(options?: { reconciled: true }): Promise<void>;
}

export type VerificationStopReason = 'cancelled' | 'timeout' | 'overflow' | 'stream-loss';
export type VerificationExit = { diagnostic?: unknown } & Pick<
  VerificationObservation['facts'],
  'exitCode' | 'signal' | 'failureFingerprint'
>;

/** A trusted supervisor, not a child_process/process-group wrapper. */
export interface VerificationExecutionPort {
  /** Null only when BOTH descendant containment and equivalent immutable inputs exist. */
  capabilityGap(): string | null;
  /** Forget immutable witnesses once their attempt is no longer authorized. */
  changed?(state: RunState): void;
  /** Refuse without spawning or spending budget; no executable-name-only authorization. */
  supports(
    state: RunState,
    group: Group,
    attempt: Attempt,
    definition: VerificationPolicyV1['checks'][number],
    control: { signal: AbortSignal; deadline: number },
  ): Promise<VerificationExecutionAdmission>;
  /** Registers durable unique ownership before any executable byte. Does not start a command.
   * The input lease excludes A→B→A, including external agent writers, until release.
   * Snapshot adapters must prove equivalence to receipt.before, not just copy files.
   * Honor cancellation/deadline during registration; cancellation forbids later
   * ownership acquisition. A lost acknowledgement is reconciled by receipt identity. */
  register(
    receipt: VerificationReceiptV1,
    admission: VerificationExecutionAdmission,
    control: { signal: AbortSignal; deadline: number },
  ): Promise<VerificationExecutionLease>;
  /** Match durable identity, terminate all descendants, await physical exit; never respawn.
   * Also fence any in-flight registration for this identity: after resolution it
   * cannot acquire ownership later, even if its registration response was lost.
   * Also revoke/release crash-surviving input protection by this durable identity,
   * including for terminal receipts (completion can precede release). Repeated calls
   * after successful cleanup must be harmless. Failure must reject rather than
   * release a possibly live admission. After success the caller uses release({reconciled:true})
   * solely for local resources; adapters MUST NOT release external protection again. */
  reconcile(receipt: VerificationReceiptV1): Promise<void>;
}

export interface VerificationExecutionLease {
  /** Runs the fence inside the protected handoff immediately before permitting execution.
   * Abort before/during handoff forbids subsequent spawn; after spawn terminates and awaits
   * the entire tree before settling start. Await each output callback;
   * deliver bounded chunks (<=64KiB) and drain both streams before resolving exit.
   * No permission/env/argv may be widened beyond this daemon-issued receipt. */
  start(options: {
    /** Optional direct physical spawn telemetry; absence stays unknown. */
    onStarted?(): void;
    /** Optional direct physical process exit telemetry, before output drain/cleanup.
     * Absence stays unknown; resolving start or stop is not equivalent telemetry. */
    onExited?(): void;
    signal: AbortSignal;
    fence(): Promise<void>;
    output(stream: VerificationLogStream, bytes: Uint8Array): Promise<void>;
  }): Promise<VerificationExit>;
  /** Idempotent even during failed start; resolves only with proof of no live tree.
   * Control-channel EOF must do this autonomously if the daemon disappears. */
  stop(reason: VerificationStopReason): Promise<void>;
  /** Only called after physical cleanup; does not refund an unknown execution budget.
   * With reconciled:true only clean local handles/buffers: reconcile already released
   * external protection. Both paths must share ownership, never free a one-shot lock twice. */
  release(options?: { reconciled: true }): Promise<void>;
}
