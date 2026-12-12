import type { ContinuationFacts } from '../../../../agents/types/index.ts';
import type { Attempt, Group, RunState } from '../../../types/index.ts';
import type { VerificationReceiptV1 } from '../../../types/verification/receipt.ts';
import type { VerificationFingerprint } from '../../../types/verification/fingerprint.ts';
import type { VerificationLogsPort } from '../../../ports/verification/logs.ts';
import { collectVerificationInputs } from '../../effects/verification-inputs/index.ts';
import type { VerificationInputsProvider } from '../context.ts';
import { readContinuationReceipt } from './receipt.ts';
import { readContinuationTree } from './tree.ts';
import {
  verificationInputRevisions,
  verificationUnitIsCurrent,
} from '../../../types/verification/scope/current.ts';

export interface ContinuationReadDependencies {
  inputs?: VerificationInputsProvider;
  logs?: VerificationLogsPort;
  /** Launch boundary only: no previous producer or check can still write to this group. */
  physicallyReady(state: RunState, group: Group, attempt: Attempt): boolean;
}

/** Latest persisted receipt per check and logical scope, including previous attempts.
 * Never replace a newer running/failed receipt with an older successful one. */
function latestReceipts(state: RunState, group: Group): VerificationReceiptV1[] {
  const latest = new Map<string, VerificationReceiptV1>();
  for (const receipt of state.verificationReceipts ?? []) {
    if (receipt.runId !== state.run.id || receipt.groupId !== group.slug) continue;
    const key = JSON.stringify([receipt.checkId, receipt.stepId, receipt.unitId, receipt.scope]);
    latest.set(key, receipt);
  }
  return [...latest.values()];
}

export async function readContinuationFacts(
  deps: ContinuationReadDependencies,
  state: RunState,
  group: Group,
  attempt: Attempt,
  worktree: string,
): Promise<ContinuationFacts> {
  const receipts = latestReceipts(state, group);
  const ready = deps.physicallyReady(state, group, attempt);
  const tree = ready
    ? await readContinuationTree(worktree, state.run.baseCommit, state.run.config.workspace.include)
    : {
        base: state.run.baseCommit,
        digest: null,
        changedPaths: [],
        complete: false,
        reasons: ['physical-barrier-unavailable'],
      };
  const checks: ContinuationFacts['checks'] = [];
  for (const receipt of receipts) {
    let current: VerificationFingerprint | undefined;
    let lease;
    try {
      const owner = group.attempts.find(
        (a) => a.seq === receipt.attemptSeq && a.generation === receipt.generation,
      );
      if (ready && owner && receipt.completion && verificationUnitIsCurrent(group, receipt))
        lease = await deps.inputs?.acquire(state, group, owner);
      if (lease)
        current = await collectVerificationInputs({
          ...lease.options(receipt),
          argv: receipt.argv,
          cwd: receipt.cwd,
          ...verificationInputRevisions(receipt),
        });
    } catch {
      // Restarted or revoked witnesses cannot establish freshness from a later tree.
    } finally {
      await lease?.release();
    }
    const fact = await readContinuationReceipt(receipt, current, deps.logs, 'system');
    if (!verificationUnitIsCurrent(group, receipt))
      fact.freshness = { status: 'stale', reasons: ['accepted-unit-changed'] };
    checks.push(fact);
  }
  return { tree, checks };
}
