import { describe, expect, it } from 'vitest';
import { dispatch, planDispatch, transition } from '../../../../src/feature/runs/machine/index.ts';
import { admitUnit } from '../../../../src/feature/runs/machine/unit/admission.ts';
import { hasPendingImplementationRecovery } from '../../../../src/feature/runs/types/unit/recovery.ts';
import { cliExit, fixture, proof, timeout } from './continuation-fixture.ts';

describe('implementation recovery owner and final telemetry regressions', () => {
  it('a conflicting observed session cannot turn timeout into hidden replay', () => {
    const { state, group: g, attempt } = fixture();
    transition(
      state,
      {
        kind: 'attempt_session',
        group: g.slug,
        seq: attempt.seq,
        sessionId: 'foreign-session',
      },
      3500,
    );
    expect(g.singleUnit!.admissions[0]!.sessionMismatch).toBe(true);
    expect(() =>
      transition(
        state,
        {
          kind: 'report',
          group: g.slug,
          seq: attempt.seq,
          report: { verdict: 'needs_human', summary: 'Untrusted session', feedback: 'Question' },
        },
        3501,
      ),
    ).toThrow(/exact session/);
    timeout(state);
    expect(g.singleUnit!.continuation?.intentSeq).toBeUndefined();
    expect(g.singleUnit!.continuation?.stopReason).toBe('session_mismatch');
    expect(g.status).toBe('needs_human');
    expect(g.humanOnly).toBe('request');
    cliExit(state);
    proof(state);
    expect(dispatch([state], 5003)).toEqual([]);
    expect(g.singleUnit!.admissions).toHaveLength(1);
    expect(() => transition(state, { kind: 'retry', group: g.slug }, 5004)).toThrow(
      /session_mismatch/,
    );
  });

  it('cancel during preparation cannot clean until explicit no-spawn settlement', () => {
    const { state, group: g, attempt } = fixture({}, false);
    transition(state, { kind: 'cancel', group: null }, 3500);
    expect(g.singleUnit!.continuation?.intentSeq).toBeUndefined();
    expect(g.singleUnit!.admissions[0]).toMatchObject({
      spawned: false,
      revoked: true,
      exited: false,
    });
    expect(hasPendingImplementationRecovery(state)).toBe(true);
    expect(state.run.finishedAt).toBeNull();
    expect(() => transition(state, { kind: 'clean' }, 3501)).toThrow();
    expect(dispatch([state], 3502)).toEqual([]);
    // Prepare has now settled without acquiring a child; cancellation stays cancelled.
    transition(state, { kind: 'attempt_deferred', group: g.slug, seq: attempt.seq }, 3503);
    expect(g.status).toBe('cancelled');
    expect(hasPendingImplementationRecovery(state)).toBe(false);
    expect(state.run.finishedAt).not.toBeNull();
    expect(() => transition(state, { kind: 'clean' }, 3504)).not.toThrow();
  });

  it.each([undefined, -1])(
    'rejects missing or stale Continue identity atomically: %s',
    (attemptSeq) => {
      const { state, group: g } = fixture({ automatic: false });
      timeout(state);
      cliExit(state);
      proof(state);
      const before = structuredClone(state);
      expect(() =>
        transition(
          state,
          {
            kind: 'retry',
            group: g.slug,
            continueImplementation: true,
            attemptSeq,
          },
          5003,
        ),
      ).toThrow('implementation continuation is no longer available');
      expect(state).toEqual(before);
    },
  );

  it('cancel after timeout retains the owner barrier without an automatic intent', () => {
    const { state, group: g } = fixture();
    timeout(state);
    transition(state, { kind: 'cancel', group: null }, 5001);
    expect(g.singleUnit!.continuation?.intentSeq).toBeUndefined();
    expect(hasPendingImplementationRecovery(state)).toBe(true);
    expect(state.run.finishedAt).toBeNull();
    expect(() => transition(state, { kind: 'clean' }, 5002)).toThrow();
    proof(state, 5003);
    expect(hasPendingImplementationRecovery(state)).toBe(true);
    cliExit(state, 100, 5004);
    expect(hasPendingImplementationRecovery(state)).toBe(false);
    expect(state.run.finishedAt).not.toBeNull();
    expect(dispatch([state], 5005)).toEqual([]);
  });

  it.each(['tree', 'runtime'] as const)(
    'queued work does not make sticky budget decisions with only %s exit',
    (first) => {
      const { state, group: g, attempt } = fixture({ stepAgentMs: 2500 });
      timeout(state);
      if (first === 'tree') proof(state);
      else cliExit(state);
      // A queued snapshot may come from controls or recovery, not just auto-continuation.
      g.status = 'queued';
      g.pending = {
        stepIndex: attempt.stepIndex,
        resume: false,
        feedback: null,
        humanAnswer: null,
      };
      expect(planDispatch([state], 6000).start).toEqual([]);
      expect(planDispatch([state], 6000).fail).toEqual([]);
      expect(dispatch([state], 6000)).toEqual([]);
      expect(g.status).toBe('queued');
      expect(g.singleUnit!.continuation?.stopReason).toBeUndefined();
      expect(g.singleUnit!.admissions).toHaveLength(1);
      if (first === 'tree') cliExit(state, 100, 6001);
      else proof(state, 6001);
      expect(dispatch([state], 6002)).toEqual([]);
      expect(g.singleUnit!.continuation?.stopReason).toBe('step_agent');
    },
  );

  it('admission itself rejects tree exit without final runtime telemetry', () => {
    const { state, group: g, attempt } = fixture();
    timeout(state);
    proof(state);
    const next = { ...structuredClone(attempt), seq: attempt.seq + 1, startedAt: 5003 };
    expect(() => admitUnit(state, g, next)).toThrow(/runtime exit telemetry/);
    expect(g.singleUnit!.admissions).toHaveLength(1);
  });

  it('timeout preserves an accepted report, revokes the owner and never auto-continues', () => {
    const { state, group: g, attempt } = fixture();
    transition(
      state,
      {
        kind: 'report',
        group: g.slug,
        seq: attempt.seq,
        report: { verdict: 'needs_human', summary: 'Accepted report', feedback: 'Check this' },
      },
      4000,
    );
    const accepted = structuredClone(attempt.report);
    timeout(state);
    expect(g.singleUnit!.admissions[0]!.revoked).toBe(true);
    expect(attempt.report).toEqual(accepted);
    expect(g.singleUnit!.continuation?.intentSeq).toBeUndefined();
    cliExit(state);
    proof(state);
    expect(attempt.report).toEqual(accepted);
    expect(g.status).toBe('failed');
    expect(dispatch([state], 5003)).toEqual([]);
  });
});
