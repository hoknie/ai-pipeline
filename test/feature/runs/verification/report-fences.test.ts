import { describe, expect, it } from 'vitest';
import { transition } from '../../../../src/feature/runs/machine/index.ts';
import type { VerificationReportContext } from '../../../../src/feature/runs/types/verification/reports.ts';
import { observation } from './helpers.ts';

function candidate() {
  const { state, attempt, start, completion } = observation();
  transition(state, { kind: 'verification_started', start }, 1600);
  transition(
    state,
    {
      kind: 'verification_finished',
      id: start.id,
      scope: start,
      completion,
    },
    1700,
  );
  const context: VerificationReportContext = {
    policy: attempt.input.review!.verification!,
    scope: {
      runId: start.runId,
      groupId: start.groupId,
      stepId: start.stepId,
      unitId: start.unitId,
      attemptSeq: start.attemptSeq,
      generation: start.generation,
      revision: start.revision,
      inputRev: start.inputRev,
    },
    receipts: state.verificationReceipts!,
    current: { [start.id]: start.before },
    intactLogRefs: [start.logRef],
  };
  const event = {
    kind: 'report' as const,
    group: start.groupId,
    seq: attempt.seq,
    report: {
      verdict: 'done' as const,
      summary: 'verified',
      feedback: null,
      implementation: { files: [], resolutions: [], checks: [{ receiptId: start.id }] },
    },
  };
  return { state, attempt, context, event };
}

describe('verification context assignment fences', () => {
  it('accepts current assignment facts and a structurally equal reordered frozen policy', () => {
    const { state, context, event } = candidate();
    context.policy = { checks: context.policy.checks, revision: context.policy.revision, v: 1 };
    expect(() => transition(state, event, 1800, context)).not.toThrow();
  });

  it.each(['generation', 'inputRev'] as const)(
    'rejects mutually matching receipt/context with stale %s relative to the actual attempt',
    (key) => {
      const { state, context, event } = candidate();
      Object.assign(context.scope, { [key]: key === 'generation' ? 999 : 'old-revision' });
      for (const receipt of context.receipts) Object.assign(receipt, { [key]: context.scope[key] });
      expect(() => transition(state, event, 1800, context)).toThrow(/another attempt/);
    },
  );
});
