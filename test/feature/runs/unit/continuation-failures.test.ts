import { describe, expect, it } from 'vitest';
import { dispatch, transition } from '../../../../src/feature/runs/machine/index.ts';
import { singleUnitScope, type FailReason } from '../../../../src/feature/runs/types/index.ts';
import { NETWORK_FAILURE_LIMIT } from '../../../../src/feature/network/types/index.ts';
import { continuationBudget } from '../../../../src/feature/runs/machine/unit/budget.ts';
import { explainFreshUnitConversation } from '../../../../src/feature/runs/machine/unit/conversation.ts';
import { continuationForAttempt } from '../../../../src/feature/runs/types/continuation/delivery.ts';
import { cliExit, fixture, proof, timeout } from './continuation-fixture.ts';
import { group } from '../helpers.ts';

function fail(state: ReturnType<typeof fixture>['state'], failure: FailReason, now = 5000) {
  const attempt = group(state).attempts.at(-1)!;
  transition(
    state,
    {
      kind: 'attempt_exited',
      group: 'group-1',
      seq: attempt.seq,
      exit: {
        sessionId: 'session-1',
        usage: { inputTokens: 100, outputTokens: 0 },
        failure,
        outsideChanges: [],
        writerElapsedMs: 2000,
      },
    },
    now,
  );
}

describe('recoverable implementation failures and preparation boundaries', () => {
  it.each([true, false])('network interruption honors automatic=%s after proof', (automatic) => {
    const { state, group: g } = fixture({ automatic });
    fail(state, { kind: 'network', problem: 'fixture connection lost' });
    expect(dispatch([state], 5001)).toEqual([]);
    expect(g.singleUnit!.admissions[0]!.exited).toBe(false);
    proof(state);
    expect(g.status).toBe(automatic ? 'queued' : 'failed');
    if (!automatic) {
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
      expect(g.pending?.managedResume).toBe(true);
    }
    expect(g.singleUnit!.spentMs).toBe(2000);
  });

  it('two daemon restarts retain one interrupted intent and the unknown-owner fence', () => {
    const { state, scope, attempt } = fixture();
    transition(state, { kind: 'unit_elapsed', scope, elapsedMs: 500 }, 3500);
    transition(state, { kind: 'interrupted' }, 4000);
    let restored = structuredClone(state);
    for (let index = 0; index < 2; index++) {
      transition(restored, { kind: 'interrupted' }, 4001 + index);
      expect(dispatch([restored], 4002 + index)).toEqual([]);
      expect(group(restored).singleUnit!.continuation?.intentSeq).toBe(attempt.seq);
      expect(group(restored).singleUnit!.admissions).toHaveLength(1);
      expect(group(restored).singleUnit!.spentMs).toBe(500);
      restored = structuredClone(restored);
    }
    cliExit(restored);
    proof(restored);
    expect(dispatch([restored], 5003)).toHaveLength(1);
    expect(group(restored).singleUnit!.spentMs).toBe(2000);
    expect(group(restored).singleUnit!.continuation?.continuations).toBe(1);
  });

  it('does not create interrupted recovery intent under a user hold', () => {
    const { state, group: g } = fixture();
    transition(state, { kind: 'hold', hold: 'paused' }, 3500);
    transition(state, { kind: 'interrupted' }, 4000);
    expect(g.singleUnit!.continuation?.intentSeq).toBeUndefined();
    expect(dispatch([state], 5000)).toEqual([]);
  });

  it('does not turn ambiguous resumed spawn errors into network or provider recovery', () => {
    const { state, group: g, attempt } = fixture();
    attempt.resumeSession = 'session-1';
    fail(state, { kind: 'spawn', message: 'session identity changed after possible task start' });
    proof(state);
    expect(g.status).toBe('failed');
    expect(g.singleUnit!.continuation?.intentSeq).toBeUndefined();
    expect(dispatch([state], 5003)).toEqual([]);
  });

  it('preserves the existing consecutive network failure ceiling', () => {
    const { state, group: g, attempt } = fixture({ maxContinuations: 100 });
    // Earlier unique failed attempts are telemetry, not new admissions in this fixture.
    const older = Array.from({ length: NETWORK_FAILURE_LIMIT - 1 }, (_, index) => ({
      ...structuredClone(attempt),
      seq: -index - 1,
      status: 'failed' as const,
      reason: { kind: 'network' as const, problem: 'fixture connection lost' },
    }));
    g.attempts.splice(g.attempts.length - 1, 0, ...older);
    fail(state, { kind: 'network', problem: 'fixture connection lost' });
    proof(state);
    expect(g.status).toBe('failed');
    expect(g.singleUnit!.continuation?.intentSeq).toBeUndefined();
  });

  it('preparation expiry proves no spawn and leaves a sticky human-only stop', () => {
    const { state, group: g, attempt, scope } = fixture({}, false);
    transition(state, { kind: 'unit_prepare_expired', scope }, 4501);
    expect(attempt.status).toBe('failed');
    expect(g.singleUnit!.admissions[0]).toMatchObject({
      spawned: false,
      revoked: true,
      exited: true,
      runtimeExited: true,
    });
    expect(g.singleUnit!.continuation?.stopReason).toBe('attempt_timeout');
    expect(g.humanOnly).toBe('request');
    transition(state, { kind: 'unit_prepare_expired', scope }, 4502);
    transition(state, { kind: 'interrupted' }, 4503);
    expect(g.singleUnit!.spentMs).toBe(0);
    expect(dispatch([state], 4504)).toEqual([]);
    expect(() => transition(state, { kind: 'unit_spawn_claimed', scope }, 4505)).toThrow();
  });

  it('stale preparation expiry cannot terminate a spawned attempt', () => {
    const { state, group: g, scope, attempt } = fixture();
    transition(state, { kind: 'unit_prepare_expired', scope }, 4501);
    expect(attempt.status).toBe('running');
    expect(g.singleUnit!.continuation?.stopReason).toBeUndefined();
  });

  it('rebuilds the full P.3 cursor with the refreshed unspawned generation', () => {
    const { state, group: g, attempt } = fixture({}, false);
    attempt.generation = 1;
    g.singleUnit!.admissions[0]!.generation = 1;
    attempt.input.singleUnit = singleUnitScope(state, g, attempt)!;
    delete attempt.input.continuationEnvelope!.provenance.cursor;
    attempt.input.continuationEnvelope = continuationForAttempt(state, g, attempt)!;
    attempt.resumeSession = 'session-1';
    expect(attempt.input.continuationEnvelope.provenance.cursor).toMatchObject({
      singleUnit: { owner: { generation: 1 } },
    });
    transition(
      state,
      {
        kind: 'conversation_unavailable',
        group: g.slug,
        seq: attempt.seq,
        reason: 'history_missing_or_truncated',
      },
      3500,
    );
    expect(attempt.generation).toBe(attempt.seq);
    expect(attempt.input.singleUnit?.generation).toBe(attempt.seq);
    expect(attempt.input.continuationEnvelope?.provenance.cursor).toMatchObject({
      singleUnit: { owner: { generation: attempt.seq } },
    });
    expect(g.singleUnit!.continuation?.continuations).toBe(0);
  });

  it('unknown terminal tokens cannot borrow a known live usage watermark', () => {
    const { state, group: g, attempt } = fixture();
    transition(
      state,
      {
        kind: 'attempt_usage',
        updates: [
          { group: g.slug, seq: attempt.seq, usage: { inputTokens: 20, outputTokens: 10 } },
        ],
      },
      3500,
    );
    timeout(state);
    cliExit(state, null);
    proof(state);
    expect(attempt.usage).toEqual({ inputTokens: 20, outputTokens: 10 });
    expect(g.singleUnit!.admissions[0]!.tokenUsageKnown).toBe(false);
    expect(g.singleUnit!.continuation?.stopReason).toBe('tokens_unknown');
    expect(dispatch([state], 5003)).toEqual([]);
  });

  it.each([true, false])('first terminal token evidence stays authoritative: known=%s', (known) => {
    const { state, group: g } = fixture({ automatic: false });
    timeout(state);
    cliExit(state, known ? 100 : null);
    cliExit(state, known ? null : 100, 5002);
    proof(state, 5003);
    expect(g.singleUnit!.admissions[0]!.tokenUsageKnown).toBe(known);
    expect(g.singleUnit!.continuation?.stopReason).toBe(known ? undefined : 'tokens_unknown');
    if (known) expect(g.singleUnit!.admissions[0]!.finalTokens).toBe(100);
    expect(g.singleUnit!.spentMs).toBe(2000);
  });

  it('explicit Continue requires saved readiness and an unheld run', () => {
    const { state, group: g } = fixture({ automatic: false });
    timeout(state);
    cliExit(state);
    proof(state);
    g.singleUnit!.continuation!.reason = 'waiting_for_writer_exit';
    expect(() =>
      transition(
        state,
        {
          kind: 'retry',
          group: g.slug,
          continueImplementation: true,
          attemptSeq: g.attempts.at(-1)!.seq,
        },
        5003,
      ),
    ).toThrow(/no longer available/);
    g.singleUnit!.continuation!.reason = 'ready_to_continue';
    state.run.hold = 'paused';
    expect(() =>
      transition(
        state,
        {
          kind: 'retry',
          group: g.slug,
          continueImplementation: true,
          attemptSeq: g.attempts.at(-1)!.seq,
        },
        5004,
      ),
    ).toThrow(/no longer available/);
    expect(g.status).toBe('failed');
  });

  it('tree proof alone does not release unmeasured agent reservation', () => {
    const { state, group: g } = fixture({ stepAgentMs: 2500 });
    g.attempts.at(-1)!.usage = { inputTokens: 100, outputTokens: 0 };
    g.singleUnit!.admissions[0]!.exited = true;
    expect(continuationBudget(state, g, 4000).reason).toBe('tokens_unknown');
  });

  it.each([
    ['specialist_changed', { specialist: 'different' }],
    ['runtime_changed', { runtime: 'claude' as const }],
    ['provider_changed', { provider: 'different' }],
    ['model_changed', { model: 'different' }],
    ['options_changed', { variant: 'different' }],
  ] as const)('explains a fresh continuation after %s', (reason, patch) => {
    const { state, group: g, attempt } = fixture();
    g.pending = { stepIndex: attempt.stepIndex, resume: true, feedback: null, humanAnswer: null };
    const previous = { ...attempt, ...patch };
    explainFreshUnitConversation(
      state,
      g,
      previous,
      {
        runtime: attempt.runtime === 'command' ? 'opencode' : attempt.runtime,
        model: attempt.model,
      },
      attempt.specialist,
      true,
      null,
    );
    expect(g.warnings.at(-1)).toContain(reason);
    expect(singleUnitScope(state, g, attempt)?.unitRevision).toBe('u3');
  });
});
