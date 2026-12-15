import { describe, expect, it, vi } from 'vitest';
import { finishAttempt } from '../../../src/feature/runs/services/effects/conversations/outcome.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { singleUnitScope } from '../../../src/feature/runs/types/unit/index.ts';
import { atReview, CONFIG } from './review/helpers.ts';
import { finish, group, run, runningAttempt, step } from './helpers.ts';
import type { ProcessExit } from '../../../src/feature/agents/services/index.ts';

function fixture() {
  const state = run(1, { configText: CONFIG });
  step(state);
  finish(state, 'done');
  state.run.continuationEnvelope = { version: 1 };
  state.run.singleUnit = {
    v: 1,
    stepId: 'code',
    unitId: 'parser',
    planRevision: 'p7',
    unitRevision: 'u3',
    inputRev: 'i9',
    budgetMs: 10000,
  };
  state.run.implementationContinuation = {
    v: 1,
    automatic: true,
    attemptTimeoutMs: 2000,
    maxContinuations: 3,
    minAttemptMs: 100,
    unitWallMs: 20000,
    unitTokens: 10000,
    stepWallMs: 30000,
    stepAgentMs: 8000,
    stepTokens: 20000,
  };
  step(state, 2100);
  const attempt = runningAttempt(state);
  attempt.resumeSession = 'exact-session';
  const scope = singleUnitScope(state, group(state), attempt)!;
  transition(state, { kind: 'unit_spawn_claimed', scope }, 2100);
  const events: Parameters<typeof transition>[1][] = [];
  const deps = {
    queue: { onLimitOf: () => 'wait' },
    context: {
      apply: async (_: unknown, event: Parameters<typeof transition>[1]) => {
        events.push(event);
        transition(state, event, 2200);
      },
    },
  } as unknown as Parameters<typeof finishAttempt>[0];
  const parts = {
    outside: { finish: async () => [], forget: vi.fn() },
    actions: { discardChanges: vi.fn() },
  } as unknown as Parameters<typeof finishAttempt>[1];
  const exit: ProcessExit = {
    code: 1,
    signal: null,
    spawnError: null,
    treeExited: false,
    writerElapsedMs: 100,
    outcome: {
      sessionId: null,
      usage: { inputTokens: 0, outputTokens: 0 },
      error: 'Session not found: exact-session',
      denials: [],
      sessionStarted: false,
      taskStarted: false,
    },
  };
  const deliver = () =>
    finishAttempt(
      deps,
      parts,
      state,
      group(state),
      { run: state.run.id, group: group(state).slug, seq: attempt.seq },
      exit,
      null,
    );
  return { state, attempt, scope, exit, events, deliver };
}

describe('implementation resume fallback authority', () => {
  it('requires observed initialization for a fresh requested session too', () => {
    const { state, attempt } = fixture();
    attempt.resumeSession = null;
    attempt.sessionId = 'requested-fresh';
    const event = {
      kind: 'report' as const,
      group: group(state).slug,
      seq: attempt.seq,
      report: { verdict: 'needs_human' as const, summary: 'Question', feedback: 'Confirm?' },
    };
    expect(() => transition(state, event, 2150)).toThrow(/exact session/);
    transition(
      state,
      {
        kind: 'attempt_session',
        group: group(state).slug,
        seq: attempt.seq,
        sessionId: 'requested-fresh',
      },
      2151,
    );
    expect(() => transition(state, event, 2152)).not.toThrow();
  });

  it('does not require an implementation admission for a resumed reviewer', () => {
    const state = atReview();
    const opted = fixture().state.run;
    state.run.singleUnit = opted.singleUnit!;
    state.run.implementationContinuation = opted.implementationContinuation!;
    const attempt = runningAttempt(state);
    attempt.resumeSession = 'review-session';
    expect(() =>
      transition(
        state,
        {
          kind: 'report',
          group: group(state).slug,
          seq: attempt.seq,
          report: { verdict: 'needs_human', summary: 'Question', feedback: 'Confirm?' },
        },
        2150,
      ),
    ).not.toThrow();
  });

  it('does not accept a report on the merely requested session ID or a later conflicting start', () => {
    const { state, attempt } = fixture();
    const report = { verdict: 'needs_human' as const, summary: 'Question', feedback: 'Confirm?' };
    const event = { kind: 'report' as const, group: group(state).slug, seq: attempt.seq, report };
    expect(() => transition(state, event, 2150)).toThrow(/exact resumed session/);
    transition(
      state,
      {
        kind: 'attempt_session',
        group: group(state).slug,
        seq: attempt.seq,
        sessionId: 'exact-session',
      },
      2151,
    );
    transition(state, event, 2152);
    expect(attempt.report?.summary).toBe('Question');
    attempt.report = null;
    transition(
      state,
      {
        kind: 'attempt_session',
        group: group(state).slug,
        seq: attempt.seq,
        sessionId: 'foreign-session',
      },
      2153,
    );
    expect(() => transition(state, event, 2154)).toThrow(/exact resumed session/);
  });

  it('holds even a proven pre-task refusal until tree exit and records fallback once before spawn', async () => {
    const { state, attempt, scope, events, deliver } = fixture();
    await deliver();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'attempt_exited',
      exit: { resumeRefusedBeforeTask: true },
    });
    const unit = group(state).singleUnit!;
    expect(unit.resumeFallbackUsed).not.toBe(true);
    expect(unit.admissions[0]!.exited).toBe(false);
    transition(
      state,
      {
        kind: 'unit_writer_exited',
        scope,
        elapsedMs: 100,
        outside: { outsideChanges: [], outsideChangesUnknown: false },
      },
      2300,
    );
    expect(unit.resumeFallbackUsed).toBe(true);
    expect(unit.spentMs).toBe(100);
    expect(attempt.status).toBe('failed');
    await deliver();
    expect(events).toHaveLength(1);
    step(state, 2400);
    const next = runningAttempt(state);
    expect(next.seq).toBe(attempt.seq + 1);
    expect(next.resumeSession).toBeNull();
    expect(next.generation).not.toBe(attempt.generation);
    expect(next.input.continuationEnvelope).toBeDefined();
    expect(next.input.prompt).toContain('task 1');
    expect(unit.spentMs).toBe(100);
  });

  it.each(['unknown', 'started'] as const)(
    'does not silently replay a %s task-start outcome',
    async (kind) => {
      const { exit, events, deliver } = fixture();
      if (kind === 'unknown') delete exit.outcome.taskStarted;
      else exit.outcome.taskStarted = true;
      await deliver();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ kind: 'attempt_exited' });
      expect(events[0]).not.toHaveProperty('exit.resumeRefusedBeforeTask');
    },
  );

  it('does not reinterpret an observed initialization as a later pre-task refusal', async () => {
    const { state, attempt, events, deliver } = fixture();
    transition(
      state,
      {
        kind: 'attempt_session',
        group: group(state).slug,
        seq: attempt.seq,
        sessionId: 'exact-session',
      },
      2150,
    );
    await deliver();
    expect(events[0]).not.toHaveProperty('exit.resumeRefusedBeforeTask');
  });

  it('keeps an earlier identity conflict terminal even if the exit repeats the expected ID', async () => {
    const { state, attempt, exit, events, deliver } = fixture();
    for (const sessionId of ['exact-session', 'foreign-session', 'exact-session'])
      transition(
        state,
        { kind: 'attempt_session', group: group(state).slug, seq: attempt.seq, sessionId },
        2150,
      );
    exit.outcome.sessionId = 'exact-session';
    await deliver();
    expect(events[0]).toMatchObject({
      kind: 'attempt_exited',
      exit: {
        failure: {
          kind: 'spawn',
          message: 'The CLI reported conflicting conversation identities',
        },
      },
    });
  });
});
