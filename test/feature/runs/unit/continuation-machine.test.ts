import { describe, expect, it } from 'vitest';
import { dispatch, transition } from '../../../../src/feature/runs/machine/index.ts';
import { singleUnitScope } from '../../../../src/feature/runs/types/index.ts';
import { continuationBudget } from '../../../../src/feature/runs/machine/unit/budget.ts';
import { group } from '../helpers.ts';
import { cliExit, fixture, proof, timeout } from './continuation-fixture.ts';

describe('implementation continuation through the existing machine', () => {
  it('revokes at timeout, waits for tree proof, then authorizes one exact-session attempt', () => {
    const { state, group: g, attempt, scope } = fixture();
    expect(g.singleUnit!.admissions[0]).toMatchObject({ reservedMs: 2000, deadlineAt: 5000 });
    expect(timeout(state).map((effect) => effect.kind)).toEqual(['stop_attempt']);
    expect(g.singleUnit!.admissions[0]).toMatchObject({ revoked: true, exited: false });
    expect(g.singleUnit!.continuation?.reason).toBe('waiting_for_writer_exit');
    expect(state.run.finishedAt).toBeNull();
    expect(dispatch([state], 5000)).toEqual([]);
    expect(() =>
      transition(
        state,
        {
          kind: 'report',
          group: g.slug,
          seq: attempt.seq,
          report: { verdict: 'done', summary: 'late', feedback: null },
        },
        5000,
      ),
    ).toThrow();
    cliExit(state);
    expect(g.singleUnit!.spentMs).toBe(2000);
    expect(dispatch([state], 5001)).toEqual([]);
    expect(proof(state).some((effect) => effect.kind === 'commit')).toBe(false);
    expect(g.status).toBe('queued');
    expect(dispatch([state], 5003)).toHaveLength(1);
    const next = g.attempts.at(-1)!;
    expect(next.resumeSession).toBe('session-1');
    expect(next.generation).toBe(attempt.generation);
    expect(next.input.singleUnit).toMatchObject({
      planRevision: 'p7',
      unitRevision: 'u3',
      inputRev: 'i9',
    });
    expect(next.input.singleUnit?.admissionId).not.toBe(scope.admissionId);
    // A duplicate retired observation cannot change the new attempt or spend twice.
    transition(state, { kind: 'unit_writer_exited', scope, elapsedMs: 2000 }, 5004);
    expect(g.singleUnit!.spentMs).toBe(2000);
    expect(g.singleUnit!.continuation?.continuations).toBe(1);
    expect(next.status).toBe('running');
    transition(
      state,
      { kind: 'unit_spawn_claimed', scope: singleUnitScope(state, g, next)! },
      5005,
    );
    timeout(state, 7003);
    cliExit(state, 100, 7004);
    proof(state, 7005);
    expect(g.status).toBe('needs_human');
    expect(g.humanOnly).toBe('request');
    expect(g.singleUnit!.continuation?.stopReason).toBe('max_continuations');
    expect(dispatch([state], 7006)).toEqual([]);
  });

  it('automatic false requires explicit retry after proof', () => {
    const { state, group: g } = fixture({ automatic: false });
    timeout(state);
    expect(state.run.finishedAt).toBeNull();
    expect(() => transition(state, { kind: 'retry', group: g.slug }, 5000)).toThrow(
      /exit is unknown/,
    );
    cliExit(state);
    proof(state);
    expect(g.status).toBe('failed');
    expect(state.run.finishedAt).not.toBeNull();
    expect(dispatch([state], 5003)).toEqual([]);
    transition(
      state,
      {
        kind: 'retry',
        group: g.slug,
        continueImplementation: true,
        attemptSeq: g.attempts.at(-1)!.seq,
      },
      5004,
    );
    expect(dispatch([state], 5005)).toHaveLength(1);
    expect(g.attempts.at(-1)?.resumeSession).toBe('session-1');
  });

  it('waits for CLI telemetry when tree proof wins the callback race', () => {
    const { state, group: g } = fixture();
    timeout(state);
    proof(state);
    expect(g.singleUnit!.continuation?.reason).toBe('waiting_for_runtime_exit');
    expect(g.singleUnit!.continuation?.stopReason).toBeUndefined();
    expect(dispatch([state], 5003)).toEqual([]);
    cliExit(state, 100, 5004);
    expect(dispatch([state], 5005)).toHaveLength(1);
    expect(g.singleUnit!.spentMs).toBe(2000);
  });

  it('ordinary Retry is fresh and a repeated explicit Continue is stale', () => {
    const { state, group: g, attempt } = fixture({ automatic: false });
    timeout(state);
    cliExit(state);
    proof(state);
    transition(state, { kind: 'retry', group: g.slug }, 5003);
    expect(dispatch([state], 5004)).toHaveLength(1);
    const next = g.attempts.at(-1)!;
    expect(next.resumeSession).toBeNull();
    expect(next.generation).not.toBe(attempt.generation);
    expect(next.input.singleUnit?.unitRevision).toBe('u3');
    expect(g.singleUnit!.spentMs).toBe(2000);
    expect(g.singleUnit!.continuation?.continuations).toBe(1);
    expect(() =>
      transition(
        state,
        {
          kind: 'retry',
          group: g.slug,
          continueImplementation: true,
          attemptSeq: attempt.seq,
        },
        5005,
      ),
    ).toThrow();
  });

  it('preserves the unit agent wallet instead of refilling it at retry', () => {
    const { state, group: g } = fixture();
    g.singleUnit!.budgetMs = 2500;
    timeout(state);
    cliExit(state);
    proof(state);
    expect(g.singleUnit!.continuation?.stopReason).toBe('unit_agent');
    expect(g.singleUnit!.spentMs).toBe(2000);
    expect(dispatch([state], 5003)).toEqual([]);
  });

  it('keeps control-off timeout failed without automatic intent', () => {
    const { state, group: g } = fixture();
    delete state.run.implementationContinuation;
    delete g.singleUnit!.continuation;
    timeout(state);
    expect(state.run.finishedAt).not.toBeNull();
    expect(() => transition(state, { kind: 'hold', hold: 'paused' }, 5000)).toThrow(
      /finished run cannot be held/,
    );
    cliExit(state);
    proof(state);
    expect(g.status).toBe('failed');
    expect(g.singleUnit!.continuation).toBeUndefined();
    expect(dispatch([state], 5003)).toEqual([]);
  });

  it.each([
    ['unit_wall', { unitWallMs: 2500 }, 100],
    ['step_wall', { stepWallMs: 2500 }, 100],
    ['step_agent', { stepAgentMs: 2500 }, 100],
    ['unit_tokens', {}, 10000],
    ['step_tokens', { stepTokens: 100 }, 100],
    ['tokens_unknown', {}, null],
  ] as const)('protects %s stops from auto-answer and replay', (reason, patch, tokens) => {
    const { state, group: g } = fixture(patch);
    timeout(state);
    cliExit(state, tokens);
    proof(state);
    expect(g.singleUnit!.continuation?.stopReason).toBe(reason);
    expect(g.humanOnly).toBe('request');
    expect(() =>
      transition(
        state,
        { kind: 'answer', group: g.slug, answer: 'try again', by: 'autopilot' },
        5003,
      ),
    ).toThrow(/only for a person/);
    transition(state, { kind: 'answer', group: g.slug, answer: 'try again', by: 'human' }, 5004);
    expect(dispatch([state], 5005)).toEqual([]);
    const restored = structuredClone(state);
    for (let index = 0; index < 2; index++) {
      transition(restored, { kind: 'interrupted' }, 5006 + index);
      expect(dispatch([restored], 5008 + index)).toEqual([]);
    }
    expect(group(restored).singleUnit!.spentMs).toBe(2000);
    expect(group(restored).singleUnit!.admissions).toHaveLength(1);
  });

  it.each(['paused', 'cancelled'] as const)('does not invent intent after user %s', (control) => {
    const { state, group: g } = fixture();
    timeout(state);
    transition(
      state,
      control === 'paused' ? { kind: 'hold', hold: 'paused' } : { kind: 'cancel', group: null },
      5001,
    );
    cliExit(state);
    proof(state);
    if (control === 'paused') transition(state, { kind: 'hold', hold: null }, 5003);
    expect(dispatch([state], 5004)).toEqual([]);
    expect(g.singleUnit!.continuation?.intentSeq).toBeUndefined();
  });

  it('does not refund unknown reserved time and uses unique token observations', () => {
    const { state, group: g } = fixture();
    const admission = g.singleUnit!.admissions[0]!;
    // Model a crash with unknown physical ownership and a partial measured interval.
    admission.elapsedMs = 500;
    g.singleUnit!.spentMs = 500;
    g.attempts.at(-1)!.usage = { inputTokens: 10, outputTokens: 20 };
    expect(continuationBudget(state, g, 4000).reason).toBe('tokens_unknown');
    state.run.implementationContinuation!.stepAgentMs = 2500;
    expect(continuationBudget(state, g, 4000).reason).toBe('tokens_unknown');
  });
});
