import type {
  VerificationExecutionAdmission,
  VerificationExecutionLease,
  VerificationExecutionPort,
} from '../../src/feature/runs/ports/index.ts';
import type { VerificationInputOptions } from '../../src/feature/runs/types/verification/input-options.ts';

/** Pure supervisor simulation for tests, NOT a sandbox for arbitrary OS commands.
 * Scripts must cooperate with AbortSignal. Never install this in production assembly. */
export function fakeVerificationExecution(options: {
  inputs: VerificationInputOptions;
  script: VerificationExecutionLease['start'];
  secrets?: readonly string[];
}) {
  const calls = { registered: 0, started: 0, stopped: 0, released: 0, reconciled: 0 };
  const executor: VerificationExecutionPort = {
    capabilityGap: () => null,
    supports: async (_state, _group, _attempt, definition) => {
      if (
        JSON.stringify(definition.argv) !== JSON.stringify(options.inputs.argv) ||
        definition.cwd !== options.inputs.cwd
      )
        throw new Error('fake invocation mismatch');
      const admission: VerificationExecutionAdmission = {
        options: options.inputs,
        redaction: { secrets: options.secrets ?? [], redactionSafe: true },
        release: async () => {
          calls.released++;
        },
      };
      return admission;
    },
    register: async () => {
      calls.registered++;
      let closed = false;
      return {
        start: async (start) => {
          await start.fence();
          start.signal.throwIfAborted();
          calls.started++;
          return options.script(start);
        },
        stop: async () => {
          calls.stopped++;
        },
        release: async () => {
          if (!closed) {
            closed = true;
            calls.released++;
          }
        },
      };
    },
    reconcile: async () => {
      calls.reconciled++;
    },
  };
  return { executor, calls };
}
