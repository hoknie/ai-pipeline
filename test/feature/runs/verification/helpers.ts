import type { VerificationFingerprint } from '../../../../src/feature/runs/types/verification/fingerprint.ts';
import type {
  VerificationStart,
  VerificationCompletion,
} from '../../../../src/feature/runs/types/verification/receipt.ts';
import { run, step, runningAttempt } from '../helpers.ts';

export const fingerprint: VerificationFingerprint = {
  schemaVersion: 1,
  keyVersion: 'key-1',
  digest: 'opaque-authenticated-inputs',
  complete: true,
  isolation: 'exclusive',
  reasons: [],
};

export function observation() {
  const state = run(1);
  step(state);
  const attempt = runningAttempt(state);
  const definition = {
    id: 'gate',
    command: 'npm test',
    scope: 'final' as const,
    source: 'project checks',
    revision: 'def-1',
    argv: ['npm', 'test'],
    cwd: '.',
  };
  attempt.input.review = {
    role: 'implementation',
    reviewerStep: 'review',
    findings: [],
    requiredChecks: ['npm test'],
    verification: { v: 1, revision: 'plan-1', checks: [definition] },
    revision: {
      run: state.run.id,
      group: 'group-1',
      implementationStep: attempt.stepId,
      implementationSeq: attempt.seq,
      reviewerStep: 'review',
      round: 1,
    },
  };
  const start: VerificationStart = {
    v: 1,
    id: 'receipt-1',
    runId: state.run.id,
    groupId: 'group-1',
    stepId: attempt.stepId,
    unitId: attempt.stepId,
    attemptSeq: attempt.seq,
    generation: attempt.generation,
    revision: 'plan-1',
    inputRev: JSON.stringify(attempt.input.review.revision),
    scope: 'final',
    checkId: 'gate',
    definition: { source: definition.source, revision: definition.revision },
    argv: definition.argv,
    cwd: definition.cwd,
    resolvedCwd: '/worktree',
    before: fingerprint,
    logRef: 'log-1',
    startedAt: 1600,
    provenance: { channel: 'daemon', invocationId: 'invocation-1', eventId: 'start-1' },
  };
  const completion: VerificationCompletion = {
    eventId: 'exit-1',
    endedAt: 1700,
    exitCode: 0,
    signal: null,
    timedOut: false,
    cancelled: false,
    after: fingerprint,
    logRef: 'log-1',
    logDigest: 'sealed-digest',
    logComplete: true,
  };
  return { state, attempt, start, completion };
}
