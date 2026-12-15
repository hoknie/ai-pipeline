import type {
  VerificationExecutionPort,
  VerificationExit,
} from '../../src/feature/runs/ports/verification/execution.ts';
import type { VerificationInputsProvider } from '../../src/feature/runs/services/index.ts';
import type { Harness } from './harness.ts';
import { inputOptions, managedConfig } from './managed-checks-helpers.ts';
import { harness, until } from './harness.ts';

/** Controlled executor: the fake agent and check both stay gated until the test releases them.
 * Counts represent actual executor starts, not request/admission calls. No real agent runs. */
export async function executionFixture(
  config = managedConfig,
  gap: string | null = null,
  setup: { environment?: NodeJS.ProcessEnv; now?: () => number } = {},
) {
  let h: Harness;
  const executions: {
    finish(exitCode: number): void;
    result: Promise<VerificationExit>;
  }[] = [];
  const reconciled: string[] = [];
  let aborts = 0;
  let releases = 0;
  const stdout = 'stdout: café\nsecond diagnostic line\n';
  const stderr = 'stderr: failure detail\nlast diagnostic line\n';
  const inputs: VerificationInputsProvider = {
    async acquire(state, group) {
      return {
        options: (receipt) => ({
          ...inputOptions(h, state, group),
          argv: [...receipt.argv],
          cwd: receipt.cwd,
        }),
        release() {},
      };
    },
  };
  const execution: VerificationExecutionPort = {
    capabilityGap: () => gap,
    async supports(state, group, _attempt, definition) {
      return {
        options: {
          ...inputOptions(h, state, group),
          argv: [...definition.argv],
          cwd: definition.cwd,
        },
        redaction: { secrets: [], redactionSafe: true },
        async release() {},
      };
    },
    async register() {
      let resolve!: (value: VerificationExit) => void;
      const result = new Promise<VerificationExit>((done) => {
        resolve = done;
      });
      const entry = { result, finish: (exitCode: number) => resolve({ exitCode, signal: null }) };
      return {
        async start({ fence, output, signal }) {
          await fence();
          if (signal.aborted) return { exitCode: null, signal: 'SIGTERM' };
          executions.push(entry);
          const abort = () => {
            aborts += 1;
            resolve({ exitCode: null, signal: 'SIGTERM' });
          };
          signal.addEventListener('abort', abort, { once: true });
          try {
            await output('stdout', Buffer.from(stdout));
            await output('stderr', Buffer.from(stderr));
            return await result;
          } finally {
            signal.removeEventListener('abort', abort);
          }
        },
        async stop() {
          resolve({ exitCode: null, signal: 'SIGTERM' });
        },
        async release() {
          releases += 1;
        },
      };
    },
    async reconcile(receipt) {
      reconciled.push(receipt.id);
    },
  };
  // Keep shared harness untouched: it forwards all trusted ApplicationOptions at runtime.
  const options = {
    verificationInputs: inputs,
    verificationExecution: execution,
    ...(setup.now ? { now: setup.now } : {}),
  };
  h = await harness(config, setup.environment ?? {}, options);
  return {
    h,
    execution,
    inputs,
    stdout,
    stderr,
    reconciled,
    get aborts() {
      return aborts;
    },
    get releases() {
      return releases;
    },
    get starts() {
      return executions.length;
    },
    async finish(index: number, exitCode: number) {
      await until(`managed executor ${index + 1}`, () => executions.length > index);
      executions[index]!.finish(exitCode);
    },
  };
}
