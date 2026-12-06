import type { VerificationExecutionPort } from '../../../ports/verification/execution.ts';
import { rejected } from '../../../../../platform/errors/index.ts';
import type { RunState } from '../../../types/index.ts';
import type { RunChecksDependencies } from '../../verification/checks.ts';
import type {
  VerificationObservation,
  VerificationReceiptV1,
} from '../../../types/verification/receipt.ts';

/** Startup only: never grants an old token or reissues a reserved command. A failed
 * ownership lookup blocks recovery instead of signalling a recycled bare PID. */
export async function recoverVerificationExecution(options: {
  process: VerificationExecutionPort;
  receipt: VerificationReceiptV1;
  now(): number;
  finish(facts: VerificationObservation['facts'], losses: readonly string[]): Promise<void>;
}): Promise<void> {
  await options.process.reconcile(options.receipt);
  if (options.receipt.completion) return;
  // Preserve a previously persisted observation verbatim for P.1 replay safety.
  if (options.receipt.observation) {
    await options.finish(options.receipt.observation.facts, options.receipt.observation.losses);
    return;
  }
  await options.finish(
    {
      eventId: `recovery:${options.receipt.id}`,
      endedAt: options.now(),
      exitCode: null,
      signal: null,
      timedOut: null,
      cancelled: true,
    },
    ['stream-loss'],
  );
}

/** Terminal persistence is not proof that crash-surviving input protection was released. */
export async function recoverManagedChecks(
  deps: Pick<RunChecksDependencies, 'states' | 'execution' | 'verification'>,
): Promise<void> {
  const visited = new Set<string>();
  const failures: unknown[] = [];
  const reconcile = async (state: RunState) => {
    if (visited.has(state.run.id)) return;
    visited.add(state.run.id);
    for (const receipt of state.verificationReceipts ?? []) {
      if (!receipt.managed) continue;
      try {
        if (!deps.execution)
          throw rejected('cannot reconcile managed check without its physical owner');
        await deps.execution.reconcile(receipt);
        if (!receipt.completion) await deps.verification.interrupt(receipt.runId, receipt.id);
      } catch (error) {
        failures.push(error);
      }
    }
  };
  for (const state of deps.states.all()) await reconcile(state);
  let cursor: string | undefined;
  do {
    const page = deps.states.page(100, cursor);
    for (const state of page.runs) await reconcile(state);
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  if (failures.length) throw new AggregateError(failures, 'managed check recovery failed');
}
