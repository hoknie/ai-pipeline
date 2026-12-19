import { randomUUID } from 'node:crypto';
import { rejected } from '../../../../platform/errors/index.ts';
import type { VerificationExecutionAdmission } from '../../ports/verification/execution.ts';
import { authorizeCheck } from '../../types/verification/scope/authorization.ts';
import type { VerificationReceiptV1 } from '../../types/verification/receipt.ts';
import { beginVerification } from './begin.ts';
import type { RunChecksDependencies } from './observations/context.ts';
import type { activeCheckWorker } from './worker-context.ts';

export type CheckContext = ReturnType<typeof activeCheckWorker>;
export type CheckAdmission = { receipt: VerificationReceiptV1; created: boolean };
type CheckOptions = NonNullable<Parameters<typeof beginVerification>[5]>;

export async function reserveCheck(
  deps: Pick<RunChecksDependencies, 'engine' | 'logs' | 'now'>,
  context: CheckContext,
  checkId: string,
  admission: VerificationExecutionAdmission,
  options: CheckOptions,
): Promise<CheckAdmission> {
  authorizeCheck(context.state, context.group, context.attempt, checkId);
  if (!deps.logs) throw rejected('managed check output storage is unavailable');
  const begun = await beginVerification(
    { engine: deps.engine, now: deps.now, logs: () => deps.logs! },
    context,
    {
      runId: context.state.run.id,
      groupId: context.group.slug,
      attemptSeq: context.attempt.seq,
      generation: context.attempt.generation,
      checkId,
      invocationId: randomUUID(),
      eventId: randomUUID(),
    },
    admission.options,
    admission.redaction,
    options,
  );
  const receipt = context.state.verificationReceipts!.find((one) => one.id === begun.id)!;
  return { receipt, created: begun.created === true };
}
