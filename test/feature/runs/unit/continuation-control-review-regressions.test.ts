import { describe, expect, it } from 'vitest';
import { dispatch, transition } from '../../../../src/feature/runs/machine/index.ts';
import { cliExit, fixture, proof, timeout } from './continuation-fixture.ts';

describe('continuation control review regressions', () => {
  it('honors a pause between pre-task resume refusal and final tree proof', () => {
    const { state, group: g, attempt, scope } = fixture();
    attempt.resumeSession = 'session-1';
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: g.slug,
        seq: attempt.seq,
        exit: {
          sessionId: 'session-1',
          usage: { inputTokens: 10, outputTokens: 0 },
          failure: null,
          outsideChanges: [],
          resumeRefusedBeforeTask: true,
        },
      },
      4000,
    );
    transition(state, { kind: 'hold', hold: 'paused' }, 4001);
    transition(
      state,
      {
        kind: 'unit_writer_exited',
        scope,
        elapsedMs: 1000,
        outside: { outsideChanges: [], outsideChangesUnknown: false },
      },
      4002,
    );
    expect(state.run.hold).toBe('paused');
    expect(attempt.status).toBe('cancelled');
    expect(attempt.reason?.kind).toBe('paused');
    expect(g.status).toBe('queued');
    expect(g.singleUnit!.admissions[0]!.exited).toBe(true);
    expect(g.singleUnit!.resumeFallbackUsed).toBeUndefined();
    expect(g.singleUnit!.continuation?.intentSeq).toBeUndefined();
    expect(g.attempts).toHaveLength(2);
    expect(dispatch([state], 4003)).toEqual([]);
  });

  it.each(['unit_wall', 'step_wall'] as const)(
    'persists a current manual Continue stop after silent %s expiry',
    (reason) => {
      const { state, group: g, attempt } = fixture({ automatic: false });
      timeout(state);
      cliExit(state);
      proof(state);
      expect(g.singleUnit!.continuation?.reason).toBe('ready_to_continue');
      const now =
        3000 +
        state.run.implementationContinuation![reason === 'unit_wall' ? 'unitWallMs' : 'stepWallMs'];
      if (reason === 'step_wall') state.run.implementationContinuation!.unitWallMs = 100000;
      const retry = {
        kind: 'retry',
        group: g.slug,
        continueImplementation: true,
        attemptSeq: attempt.seq,
      } as const;
      const beforeStale = structuredClone(state);
      expect(() => transition(state, { ...retry, attemptSeq: attempt.seq - 1 }, now)).toThrow(
        /no longer available/,
      );
      expect(state).toEqual(beforeStale);
      expect(() => transition(state, retry, now)).not.toThrow();
      expect(g.status).toBe('needs_human');
      expect(g.humanOnly).toBe('request');
      expect(g.singleUnit!.continuation?.stopReason).toBe(reason);
      expect(g.singleUnit!.continuation?.intentSeq).toBeUndefined();
      expect(dispatch([state], now + 1)).toEqual([]);
      const saved = structuredClone(state);
      transition(saved, { kind: 'interrupted' }, now + 2);
      expect(saved.groups[0]!.singleUnit!.continuation?.stopReason).toBe(reason);
      expect(dispatch([saved], now + 3)).toEqual([]);
    },
  );

  it.each(['unknown', 'outside', 'used'] as const)(
    'ordinary Retry restores fresh pending input after refused fallback: %s',
    (reason) => {
      const { state, group: g, attempt } = fixture();
      attempt.resumeSession = 'session-1';
      if (reason === 'used') g.singleUnit!.resumeFallbackUsed = true;
      transition(
        state,
        {
          kind: 'attempt_exited',
          group: g.slug,
          seq: attempt.seq,
          exit: {
            sessionId: 'session-1',
            usage: { inputTokens: 10, outputTokens: 0 },
            failure: null,
            outsideChanges: reason === 'outside' ? ['outside.txt'] : [],
            outsideChangesUnknown: reason === 'unknown',
            resumeRefusedBeforeTask: true,
            writerTreeExited: true,
            writerElapsedMs: 1000,
          },
        },
        4000,
      );
      expect(g.status).toBe('failed');
      expect(g.pending).toBeNull();
      expect(dispatch([state], 4001)).toEqual([]);
      transition(state, { kind: 'retry', group: g.slug }, 4002);
      expect(g.status).toBe('queued');
      expect(g.pending).toMatchObject({ stepIndex: attempt.stepIndex, resume: false });
      expect(g.pending?.managedResume).toBeUndefined();
      expect(g.pending?.keepRuntime).toBeUndefined();
      expect(dispatch([state], 4003)).toHaveLength(1);
      expect(g.attempts.at(-1)!.resumeSession).toBeNull();
      expect(g.attempts.at(-1)!.generation).not.toBe(attempt.generation);
    },
  );
});
