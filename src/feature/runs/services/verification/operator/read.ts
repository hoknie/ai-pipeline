import { rejected } from '../../../../../platform/errors/index.ts';
import { findGroup, stepsOf, type Group, type RunState } from '../../../types/index.ts';
import type { ManagedCheckView } from '../../../types/observations/managed.ts';
import {
  supersededVerificationReceipt,
  type VerificationReceiptV1,
} from '../../../types/verification/receipt.ts';
import { verificationReceiptFreshness } from '../../../types/verification/freshness.ts';
import {
  verificationInputRevisions,
  verificationUnitIsCurrent,
} from '../../../types/verification/scope/current.ts';
import type {
  VerificationLogDescriptor,
  VerificationLogStream,
} from '../../../types/verification/logs.ts';
import { collectVerificationInputs } from '../../effects/verification-inputs/index.ts';
import type { VerificationLogsPort } from '../../../ports/index.ts';
import { verificationLogScope, type VerificationInputsProvider } from '../context.ts';
import { verificationLogDigest } from '../integrity.ts';
import { eligibleReruns } from '../../../machine/operator.ts';

type Scope = { runId: string; group: string; step: string; attempt?: number };
type Dependencies = { inputs?: VerificationInputsProvider; logs?: VerificationLogsPort };

/** Historical links address the exact attempt fence, never the currently active writer. */
function matchingReceipts(state: RunState, group: Group, scope: Scope) {
  const attempts = new Map(
    group.attempts.filter((a) => a.stepId === scope.step).map((a) => [a.seq, a]),
  );
  return (state.verificationReceipts ?? []).filter(
    (r) =>
      r.v === 1 &&
      r.provenance.channel === 'daemon' &&
      r.runId === scope.runId &&
      r.groupId === scope.group &&
      r.stepId === scope.step &&
      (scope.attempt === undefined || r.attemptSeq === scope.attempt) &&
      attempts.get(r.attemptSeq)?.generation === r.generation,
  );
}

async function savedLog(
  logs: VerificationLogsPort | undefined,
  subject: string,
  receipt: VerificationReceiptV1,
) {
  if (!logs || receipt.completion?.logRef !== receipt.logRef || !receipt.completion.logDigest)
    return null;
  try {
    const descriptor = await logs.metadata(subject, verificationLogScope(receipt), receipt.logRef);
    if (
      descriptor.losses.includes('integrity-unavailable') ||
      descriptor.losses.includes('redaction-unsafe') ||
      verificationLogDigest(descriptor) !== receipt.completion.logDigest
    )
      return null;
    return descriptor;
  } catch {
    return null;
  }
}

async function currentInputs(
  deps: Dependencies,
  state: RunState,
  group: Group,
  receipt: VerificationReceiptV1,
) {
  const owner = group.attempts.find((a) => a.seq === receipt.attemptSeq);
  if (!owner || !receipt.completion || !deps.inputs || state.run.cleanedAt !== null)
    return undefined;
  let lease;
  try {
    lease = await deps.inputs.acquire(state, group, owner);
    if (!lease) return undefined;
    return await collectVerificationInputs({
      ...lease.options(receipt),
      argv: receipt.argv,
      cwd: receipt.cwd,
      ...verificationInputRevisions(receipt),
    });
  } catch {
    // No authorized sample: do not present historical success as current evidence.
    return undefined;
  } finally {
    await lease?.release();
  }
}

async function checkView(
  deps: Dependencies,
  state: RunState,
  group: Group,
  receipt: VerificationReceiptV1,
  descriptor: VerificationLogDescriptor | null,
  rerunnable: boolean,
): Promise<ManagedCheckView> {
  const stale =
    (receipt.planRevision !== undefined &&
      group.unitPlan !== undefined &&
      receipt.planRevision !== group.unitPlan.revision.revision) ||
    !verificationUnitIsCurrent(group, receipt) ||
    supersededVerificationReceipt(receipt, state.verificationReceipts ?? []);
  const freshness = stale
    ? 'stale'
    : verificationReceiptFreshness(
        receipt,
        descriptor?.complete ? await currentInputs(deps, state, group, receipt) : undefined,
        descriptor?.complete ? [receipt.logRef] : [],
      ).status;
  return {
    id: receipt.id,
    checkId: receipt.checkId,
    attempt: receipt.attemptSeq,
    scope: receipt.scope,
    outcome: receipt.status,
    freshness,
    log: descriptor ? 'available' : 'unavailable',
    rerunnable,
  };
}

export async function readOperatorChecks(
  deps: Dependencies,
  state: RunState,
  group: Group,
  scope: Scope,
  subject: string,
) {
  const receipts = matchingReceipts(state, group, scope).slice(-100).reverse();
  const eligible = new Set(
    scope.attempt === undefined ? eligibleReruns(state, group, scope.step).map((r) => r.id) : [],
  );
  const checks: ManagedCheckView[] = [];
  for (let index = 0; index < receipts.length; index += 4) {
    const batch = await Promise.all(
      receipts.slice(index, index + 4).map(async (receipt) => ({
        receipt,
        descriptor: await savedLog(deps.logs, subject, receipt),
      })),
    );
    // Log lookups can overlap, but each current-input sample must release the
    // run/group lease before the next receipt in this read attempts to acquire it.
    for (const { receipt, descriptor } of batch) {
      checks.push(
        await checkView(deps, state, group, receipt, descriptor, eligible.has(receipt.id)),
      );
    }
  }
  return checks;
}

export async function readOperatorOutput(
  deps: Dependencies,
  state: RunState,
  subject: string,
  scope: Scope & {
    attempt: number;
    receiptId: string;
    stream: VerificationLogStream;
    offset: number;
    limit: number;
  },
) {
  const group = findGroup(state, scope.group);
  const receipt =
    group && stepsOf(state.run, group).some((step) => step.id === scope.step)
      ? matchingReceipts(state, group, scope).find((r) => r.id === scope.receiptId)
      : undefined;
  if (!receipt || !deps.logs || !(await savedLog(deps.logs, subject, receipt)))
    throw rejected('verification log is not available');
  return deps.logs.page(
    subject,
    verificationLogScope(receipt),
    receipt.logRef,
    scope.stream,
    scope.offset,
    scope.limit,
  );
}
