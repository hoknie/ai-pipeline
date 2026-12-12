import type { Attempt, Group, RunState } from '../../types/index.ts';
import type { VerificationReceiptV1, VerificationScope } from '../../types/verification/receipt.ts';
import type { VerificationLogScope } from '../../types/verification/logs.ts';
import type { VerificationInputOptions } from '../effects/verification-inputs/index.ts';
import { currentVerificationScope } from '../../types/verification/scope/current.ts';

/** A trusted adapter holds this barrier until the machine has consumed the freshly read facts. */
export interface VerificationInputLease {
  options(receipt: VerificationReceiptV1): VerificationInputOptions;
  release(): void | Promise<void>;
}

export interface VerificationInputsProvider {
  acquire(state: RunState, group: Group, attempt: Attempt): Promise<VerificationInputLease>;
}

/** This slice has one unit per implementation attempt; no new unit scheduler is introduced. */
export function verificationScope(
  state: RunState,
  group: Group,
  attempt: Attempt,
): VerificationScope {
  return currentVerificationScope(state, group, attempt);
}

export function verificationLogScope(
  receipt: Pick<
    VerificationReceiptV1,
    'runId' | 'groupId' | 'stepId' | 'unitId' | 'attemptSeq' | 'generation' | 'provenance'
  >,
): VerificationLogScope {
  const { runId, groupId, stepId, unitId, attemptSeq, generation } = receipt;
  return {
    runId,
    groupId,
    stepId,
    unitId,
    attemptSeq,
    generation,
    invocationId: receipt.provenance.invocationId,
  };
}
