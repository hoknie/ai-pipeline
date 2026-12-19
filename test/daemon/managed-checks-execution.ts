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
  setup: {
    environment?: NodeJS.ProcessEnv;
    configureInputs?(defaults: ReturnType<typeof inputOptions>): ReturnType<typeof inputOptions>;
    runtime?: Parameters<typeof harness>[3];
    now?: () => number;
    observationClock?: { epoch: string; now(): number };
    telemetry?: boolean;
    exitTelemetry?: boolean;
    output?: { stdout: string; stderr: string };
    outputForCheck?(index: number): { stdout: string; stderr: string };
    drain?(): Promise<void>;
    cleanup?(): Promise<void>;
  } = {},
) {
  let h: Harness;
  const executions: {
    finish(exitCode: number | null, diagnostic?: unknown): void;
    result: Promise<VerificationExit>;
  }[] = [];
  const reconciled: string[] = [];
  let aborts = 0;
  let releases = 0;
  const { stdout, stderr } = setup.output ?? {
    stdout: 'stdout: café\nsecond diagnostic line\n',
    stderr: 'stderr: failure detail\nlast diagnostic line\n',
  };
  const configure = (defaults: ReturnType<typeof inputOptions>) =>
    setup.configureInputs?.(defaults) ?? defaults;
  const inputs: VerificationInputsProvider = {
    async acquire(state, group) {
      return {
        options: (receipt) =>
          configure({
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
        options: configure({
          ...inputOptions(h, state, group),
          argv: [...definition.argv],
          cwd: definition.cwd,
        }),
        redaction: { secrets: [], redactionSafe: true },
        async release() {},
      };
    },
    async register() {
      let resolve!: (value: VerificationExit) => void;
      let exited = false;
      let notifyExit: (() => void) | undefined;
      const result = new Promise<VerificationExit>((done) => {
        resolve = done;
      });
      const settle = (exit: VerificationExit) => {
        if (exited) return;
        exited = true;
        notifyExit?.();
        resolve(exit);
      };
      const entry = {
        result,
        finish: (exitCode: number | null, diagnostic?: unknown) =>
          settle({ exitCode, signal: null, diagnostic }),
      };
      return {
        async start({ fence, output, signal, onStarted, onExited }) {
          await fence();
          if (signal.aborted) return { exitCode: null, signal: 'SIGTERM' };
          if (setup.exitTelemetry ?? setup.telemetry)
            notifyExit = () => {
              onExited?.();
              onExited?.();
            };
          const streams = setup.outputForCheck?.(executions.length) ?? { stdout, stderr };
          executions.push(entry);
          if (setup.telemetry) {
            onStarted?.();
            onStarted?.();
          }
          const abort = () => {
            aborts += 1;
            settle({ exitCode: null, signal: 'SIGTERM' });
          };
          signal.addEventListener('abort', abort, { once: true });
          try {
            for (const [stream, text] of [
              ['stdout', streams.stdout],
              ['stderr', streams.stderr],
            ] as const) {
              const bytes = Buffer.from(text);
              // Model real supervisor frames; the output port refuses callbacks over 64 KiB.
              for (let offset = 0; offset < bytes.length; offset += 16_384) {
                await output(stream, bytes.subarray(offset, offset + 16_384));
              }
            }
            const exit = await result;
            await setup.drain?.();
            return exit;
          } finally {
            signal.removeEventListener('abort', abort);
          }
        },
        async stop() {
          settle({ exitCode: null, signal: 'SIGTERM' });
          await setup.cleanup?.();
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
    ...(setup.observationClock ? { observationClock: setup.observationClock } : {}),
  };
  h = await harness(config, setup.environment ?? {}, options, setup.runtime);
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
    async finish(index: number, exitCode: number | null, diagnostic?: unknown) {
      await until(`managed executor ${index + 1}`, () => executions.length > index);
      executions[index]!.finish(exitCode, diagnostic);
    },
  };
}
