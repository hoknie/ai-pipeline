import type { RunChecksDependencies } from '../../verification/checks.ts';
import type { VerificationReceiptV1 } from '../../../types/verification/receipt.ts';
import { observationEmitter } from './emit.ts';

export function checkObservation(deps: RunChecksDependencies, receipt: VerificationReceiptV1) {
  const state = deps.states.get(receipt.runId);
  const index = state.verificationReceipts?.findIndex((r) => r.id === receipt.id) ?? -1;
  const emitter = observationEmitter(
    { context: deps.engine, observationClock: deps.observationClock },
    state,
    { run: receipt.runId, group: receipt.groupId, seq: receipt.attemptSeq },
  );
  // The command interval does NOT imply the agent is blocked waiting for it.
  return (boundary: 'begin' | 'end', timing?: 'unknown') =>
    emitter.boundary(
      'check',
      boundary,
      index + 1,
      undefined,
      timing === 'unknown' ? null : undefined,
    );
}
