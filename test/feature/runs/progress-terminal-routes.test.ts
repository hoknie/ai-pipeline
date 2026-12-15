import { expect, it } from 'vitest';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { stepsOf, type RunState } from '../../../src/feature/runs/types/index.ts';
import { observationsView } from '../../../src/presentation/ipc/views/observations/attempt.ts';
import { temporaryStorage } from '../storage.ts';
import { failures, setup } from './progress-recovery-helpers.ts';
import { code, complete, finding, group, review, runningAttempt, step } from './review/helpers.ts';

function reload(state: RunState) {
  const db = temporaryStorage();
  try {
    db.runs.saveRun(state);
    return db.runs.loadRun(state.run.id)!;
  } finally {
    db.database.close();
  }
}

const exit = {
  usage: { inputTokens: 5, outputTokens: 2 },
  failure: null,
  sessionId: null,
  outsideChanges: [],
  writerTreeExited: false,
};

it.each([
  ['observe', true],
  ['enforce', true],
  ['enforce', false],
  ['off', true],
] as const)(
  'timeout in %s with read telemetry %s keeps its diagnosis after physical exit',
  (mode, reads) => {
    let state = setup('observe');
    state.run.implementationProgress = { v: 1, mode };
    state.run.implementationContinuation!.automatic = false;
    const a = runningAttempt(state);
    const scope = a.input.singleUnit!;
    const edge = { group: scope.groupId, seq: a.seq };
    const read = () => observationsView(state, edge.group, a.seq);
    transition(state, { kind: 'unit_spawn_claimed', scope }, 1600);
    if (reads)
      transition(
        state,
        {
          kind: 'attempt_observation',
          ...edge,
          stamp: {
            epoch: 'e',
            at: 2000,
            fact: {
              v: 1,
              kind: 'read',
              parser: 1,
              source: 'opencode',
              ordinal: 1,
              boundary: 'point',
            },
          },
        },
        2000,
      );
    const timeout = { kind: 'timed_out' as const, ...edge };
    expect(transition(state, timeout, 2500).map((e) => e.kind)).toEqual(['stop_attempt']);
    expect(a).toMatchObject({ status: 'failed', reason: { kind: 'timeout' } });
    const decision = read().decision;
    if (mode === 'off') expect(decision).toBeUndefined();
    else
      expect(decision).toMatchObject({
        mode,
        class: 'unknown',
        action: 'diagnose',
        refs: [`attempt:${a.seq}`],
        reason: expect.stringContaining('verified outcome'),
      });
    expect(transition(state, timeout, 2501)).toEqual([]);
    transition(state, { kind: 'attempt_exited', ...edge, exit }, 2502);
    state = reload(state);
    transition(state, { kind: 'unit_writer_exited', scope, elapsedMs: 1000 }, 2503);
    state = reload(state);
    expect(read().decision).toEqual(decision);
    expect(group(state).singleUnit?.continuation?.reason).toBe('ready_to_continue');
    expect(group(state).pending?.recoveryFor).toBeUndefined();
    expect(step(state, 2504)).toEqual([]);
  },
);

it.each(['no_report', 'network', 'usage_limit'] as const)(
  'series followed by %s uses the normal exit path',
  (kind) => {
    let state = setup('observe');
    state.run.implementationContinuation!.automatic = false;
    const { scope } = failures(state);
    const read = () => observationsView(state, scope.groupId, scope.attemptSeq);
    const initial = read().decision;
    expect(initial).toMatchObject({
      class: 'repeated-error',
      refs: ['receipt:0', 'receipt:1', 'receipt:2'],
    });
    const failure =
      kind === 'network'
        ? { kind, problem: 'private address' }
        : kind === 'usage_limit'
          ? { kind, resetsAt: null }
          : null;
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: scope.groupId,
        seq: scope.attemptSeq,
        exit: { ...exit, failure },
      },
      1800,
    );
    expect(read().decision).toEqual(initial);
    state = reload(state);
    transition(state, { kind: 'unit_writer_exited', scope, elapsedMs: 100 }, 1801);
    state = reload(state);
    expect(group(state).attempts.at(-1)?.reason?.kind).toBe(kind);
    if (failure)
      expect(read().decision).toMatchObject({
        class: 'infra',
        reason: expect.stringContaining(kind),
      });
    else expect(read().decision).toEqual(initial);
    expect(group(state).pending?.recoveryFor).toBeUndefined();
    expect(group(state).singleUnit?.admissions).toHaveLength(1);
  },
);

it.each([
  ['enforce', 3, 3, 'plan'],
  ['observe', 3, 3, 'code'],
  ['off', 3, 3, 'code'],
  ['enforce', 2, 3, 'max_continuations'],
  ['enforce', 3, 2, 'max_rounds'],
] as const)(
  'partial closure in %s, wallet %i, rounds %i routes to %s',
  (mode, limit, rounds, next) => {
    let state = setup('observe');
    state.run.implementationProgress = { v: 1, mode };
    state.run.implementationContinuation!.maxContinuations = limit;
    stepsOf(state.run, group(state)).find((s) => s.id === 'review')!.onReject!.maxRounds = rounds;
    const both = [finding('A'), finding('B')];
    const refs: string[] = [];
    for (let i = 0; i < 3; ++i) {
      code(state);
      step(state);
      refs.push(`attempt:${runningAttempt(state).seq}`);
      review(state, i === 2 ? [finding('B')] : both, i === 2 ? ['A'] : []);
      if (i < 2) step(state);
    }
    state = reload(state);
    const g = group(state);
    const source = g.attempts.at(-1)!;
    const read = () => observationsView(state, g.slug, source.seq).decision;
    if (mode !== 'off')
      expect(read()).toMatchObject({
        class: 'repeated-error',
        refs,
        reason: expect.stringContaining('Finding B'),
      });
    else expect(read()).toBeUndefined();
    expect(g.rejections.review).toBe(3);
    expect(g.singleUnit?.continuation?.continuations).toBe(2);
    const ack = { kind: 'commit_succeeded' as const, group: g.slug, seq: source.seq };
    expect(transition(state, ack, 2003)).toEqual([]);
    expect(g.rejections.review).toBe(3);
    if (next === 'max_rounds' || next === 'max_continuations') {
      expect(step(state)).toEqual([]);
      expect(g.status).toBe('needs_human');
      expect(g.humanOnly).toBeTruthy();
      expect(read()).toMatchObject({ disposition: 'human_only', budget: { reason: next } });
      expect(() =>
        transition(state, { kind: 'answer', group: g.slug, answer: 'go', by: 'autopilot' }, 2004),
      ).toThrow();
      expect(g.singleUnit?.admissions).toHaveLength(3);
      return;
    }
    expect(g.pending?.recoveryFor).toBe(next === 'plan' ? 'review' : undefined);
    expect(step(state)).toHaveLength(1);
    const admitted = runningAttempt(state);
    expect(admitted.stepId).toBe(next);
    expect(g.singleUnit?.continuation?.continuations).toBe(3);
    expect(g.singleUnit?.admissions).toHaveLength(4);
    if (next === 'plan') {
      expect(read()).toMatchObject({ disposition: 'recovery', budget: { roundsRemaining: 0 } });
      expect(admitted.input.review?.findings.map((f) => f.id)).toEqual(['B']);
      const packet = JSON.stringify(admitted.input.continuationEnvelope?.records);
      for (const ref of refs) expect(packet).toContain(ref);
      expect(packet).toContain('Finding B');
      expect(step(state)).toEqual([]);
      complete(state, {
        verdict: 'done',
        summary: 'Fix B',
        feedback: null,
        strategy: {
          summary: 'Check fixture',
          slices: [{ title: 'B', acceptance: 'unchanged criterion' }],
        },
      });
      expect(step(state)).toEqual([]);
      expect(g.singleUnit?.continuation?.stopReason).toBe('max_continuations');
    }
  },
);
