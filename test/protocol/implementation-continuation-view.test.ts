import { describe, expect, it } from 'vitest';
import { atReview, group, runningAttempt } from '../feature/runs/review/helpers.ts';
import { groupView } from '../../src/presentation/ipc/views/groups.ts';
import { implementationContinuationView } from '../../src/presentation/ipc/views/recovery/implementation.ts';
import { transition } from '../../src/feature/runs/machine/index.ts';

function fixture() {
  const state = atReview();
  const current = group(state);
  const attempt = runningAttempt(state);
  attempt.stepId = 'code';
  attempt.status = 'failed';
  attempt.reason = { kind: 'timeout' };
  attempt.report = null;
  current.status = 'failed';
  state.run.implementationContinuation = {
    v: 1,
    automatic: false,
    attemptTimeoutMs: 2000,
    maxContinuations: 1,
    minAttemptMs: 1000,
    unitWallMs: 20000,
    unitTokens: 10000,
    stepWallMs: 30000,
    stepAgentMs: 8000,
    stepTokens: 20000,
  };
  const descriptor = {
    v: 1 as const,
    stepId: 'code',
    unitId: 'parser',
    planRevision: 'p7',
    unitRevision: 'u3',
    inputRev: 'i9',
    budgetMs: 5000,
  };
  state.run.singleUnit = descriptor;
  current.singleUnit = {
    ...descriptor,
    spentMs: 2000,
    admissions: [
      {
        admissionId: 'a1',
        attemptSeq: attempt.seq,
        generation: attempt.generation,
        elapsedMs: 2000,
        revoked: true,
        exited: false,
        spawned: true,
        runtimeExited: true,
      },
    ],
    continuation: {
      firstAdmittedAt: 1000,
      continuations: 0,
      intentSeq: attempt.seq,
      reason: 'waiting_for_writer_exit',
    },
  };
  return { state, current, attempt, unit: current.singleUnit };
}

describe('group-scoped implementation recovery projection', () => {
  it('projects a definitive session conflict before the writer tree has exited', () => {
    const { state, current, unit } = fixture();
    current.status = 'needs_human';
    unit.continuation!.stopReason = 'session_mismatch';
    expect(unit.admissions[0]!.exited).toBe(false);
    expect(implementationContinuationView(state, current)).toMatchObject({
      state: 'stopped',
      reason: 'session_mismatch',
      canContinue: false,
    });
  });
  it.each([undefined, 0, 999])(
    'atomically rejects Continue for stale displayed attempt %s',
    (attemptSeq) => {
      const { state, current, unit } = fixture();
      unit.admissions[0]!.exited = true;
      unit.continuation!.reason = 'ready_to_continue';
      const before = structuredClone(state);
      expect(() =>
        transition(
          state,
          {
            kind: 'retry',
            group: current.slug,
            continueImplementation: true,
            ...(attemptSeq === undefined ? {} : { attemptSeq }),
          },
          5000,
        ),
      ).toThrow('implementation continuation is no longer available');
      expect(state).toEqual(before);
    },
  );

  it.each(['running', 'needs_human', 'merged'] as const)(
    'does not revive a historical interruption after Continue in %s',
    (status) => {
      const { state, current, attempt, unit } = fixture();
      unit.admissions[0]!.exited = true;
      delete unit.continuation!.intentSeq;
      current.status = status;
      current.attempts.push({ ...attempt, seq: attempt.seq + 1, stepId: 'review', reason: null });
      expect(implementationContinuationView(state, current)).toBeUndefined();
    },
  );

  it('projects a saved budget stop before any attempt without inventing an attempt number', () => {
    const { state, current, unit } = fixture();
    state.run.implementationContinuation!.unitTokens = 0;
    current.attempts = [];
    current.status = 'needs_human';
    unit.admissions = [];
    unit.continuation = {
      firstAdmittedAt: 1000,
      continuations: 0,
      reason: 'unit_tokens',
      stopReason: 'unit_tokens',
    };
    const view = implementationContinuationView(state, current);
    expect(view).toMatchObject({ state: 'stopped', reason: 'unit_tokens', canContinue: false });
    expect(view).not.toHaveProperty('attemptSeq');
  });

  it.each(['timeout', 'interrupted', 'network'] as const)(
    'projects saved recovery for %s only within the policy unit',
    (kind) => {
      const { state, current, attempt } = fixture();
      attempt.reason = kind === 'network' ? { kind, problem: 'connection lost' } : { kind };
      expect(implementationContinuationView(state, current)).toMatchObject({
        state: 'waiting_exit',
        attemptSeq: attempt.seq,
        canContinue: false,
      });
      attempt.stepId = 'unrelated';
      expect(implementationContinuationView(state, current)).toBeUndefined();
    },
  );

  it('shows the physical barrier despite CLI exit without authorizing Continue', () => {
    const { state, current } = fixture();
    const before = structuredClone(state);
    expect(implementationContinuationView(state, current)).toMatchObject({
      state: 'waiting_exit',
      canContinue: false,
      automatic: false,
    });
    const view = groupView(state, current, '/worktree', null, 5000);
    expect(view.singleUnit).toMatchObject({ limitMs: 5000, spentMs: 2000, remainingMs: 3000 });
    expect(view.implementationContinuation?.state).toBe('waiting_exit');
    expect(state).toEqual(before);
  });

  it('offers Continue only for the saved ready decision after exit and without a hold', () => {
    const { state, current, unit } = fixture();
    unit.admissions[0]!.exited = true;
    expect(implementationContinuationView(state, current)?.canContinue).toBe(false);
    unit.continuation!.reason = 'ready_to_continue';
    expect(implementationContinuationView(state, current)).toMatchObject({
      state: 'ready',
      canContinue: true,
    });
    state.run.hold = 'paused';
    expect(implementationContinuationView(state, current)?.canContinue).toBe(false);
  });

  it('keeps the stop reason distinct from known agent consumption', () => {
    const { state, current, unit } = fixture();
    unit.admissions[0]!.exited = true;
    unit.continuation!.stopReason = 'tokens_unknown';
    expect(implementationContinuationView(state, current)).toMatchObject({
      state: 'stopped',
      reason: 'tokens_unknown',
      canContinue: false,
    });
    unit.continuation!.stopReason = 'max_continuations';
    expect(implementationContinuationView(state, current)?.reason).toBe('max_continuations');
  });

  it('waits for final runtime telemetry even after the process-tree proof', () => {
    const { state, current, unit } = fixture();
    unit.admissions[0]!.exited = true;
    unit.admissions[0]!.runtimeExited = false;
    unit.continuation!.reason = 'waiting_for_runtime_exit';
    expect(implementationContinuationView(state, current)).toMatchObject({
      state: 'waiting_exit',
      reason: 'waiting_for_runtime_exit',
      canContinue: false,
    });
  });

  it('does not project a wallet from a different saved assignment', () => {
    const { state, current, unit } = fixture();
    unit.inputRev = 'other-input';
    expect(implementationContinuationView(state, current)).toBeUndefined();
  });

  it('omits the block before interruption, with opt-in off, and for another group', () => {
    const { state, current, unit, attempt } = fixture();
    expect(implementationContinuationView(state, structuredClone(current))).toBeUndefined();
    expect(
      groupView(state, current, '/worktree', null, 5000, null, undefined, false)
        .implementationContinuation,
    ).toBeUndefined();
    delete unit.continuation!.reason;
    expect(implementationContinuationView(state, current)).toBeUndefined();
    unit.continuation!.reason = 'timeout';
    attempt.reason = null;
    expect(implementationContinuationView(state, current)).toBeUndefined();
    attempt.reason = { kind: 'timeout' };
    state.run.implementationContinuation = null;
    expect(implementationContinuationView(state, current)).toBeUndefined();
  });
});
