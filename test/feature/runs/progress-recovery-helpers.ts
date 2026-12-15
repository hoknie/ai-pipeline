import { expect } from 'vitest';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import type { RunState } from '../../../src/feature/runs/types/index.ts';
import { temporaryStorage } from '../storage.ts';
import { run, step, finish, group, runningAttempt } from './helpers.ts';
import { code, complete, CONFIG, finding, review } from './review/helpers.ts';
import { observation } from './verification/helpers.ts';

export function setup(mode: 'enforce' | 'observe') {
  const state = run(1, { configText: CONFIG });
  Object.assign(state.run, {
    implementationProgress: { v: 1, mode },
    progressObservations: { v: 1 },
    continuationEnvelope: { version: 1 },
    singleUnit: {
      v: 1,
      stepId: 'code',
      unitId: 'form',
      planRevision: 'p',
      unitRevision: 'u',
      inputRev: 'r',
      budgetMs: 10000,
    },
    implementationContinuation: {
      v: 1,
      automatic: true,
      attemptTimeoutMs: 1000,
      maxContinuations: 20,
      minAttemptMs: 100,
      unitWallMs: 10000,
      stepWallMs: 10000,
      stepAgentMs: 10000,
      unitTokens: 10000,
      stepTokens: 10000,
    },
  });
  step(state);
  finish(state, 'done');
  step(state);
  return state;
}

export function failures(
  state: RunState,
  beforeThird?: (
    event: Extract<
      import('../../../src/feature/runs/machine/events.ts').Event,
      { kind: 'verification_finished' }
    >,
  ) => void,
) {
  const f = observation();
  const a = runningAttempt(state);
  const scope = a.input.singleUnit!;
  a.input.review!.verification = f.attempt.input.review!.verification;
  transition(state, { kind: 'unit_spawn_claimed', scope }, 1600);
  const fire = (i: number) => {
    const start = {
      ...f.start,
      ...scope,
      startedAt: 1600 + i * 10,
      id: `receipt-${i}`,
      logRef: `log-${i}`,
      provenance: { channel: 'daemon' as const, invocationId: `i${i}`, eventId: `s${i}` },
    };
    transition(state, { kind: 'verification_started', start }, start.startedAt);
    const event = {
      kind: 'verification_finished' as const,
      scope: start,
      id: start.id,
      completion: {
        ...f.completion,
        endedAt: start.startedAt + 1,
        logRef: start.logRef,
        exitCode: 1,
        eventId: `exit${i}`,
        failureFingerprint: { parser: 1 as const, digest: 'a'.repeat(64) },
      },
    };
    if (i === 3 && beforeThird) {
      beforeThird(event);
      return [];
    }
    const effects = transition(state, event, 1700 + i);
    expect(transition(state, event, 1700 + i)).toEqual([]);
    return effects;
  };
  expect(fire(1)).toEqual([]);
  expect(fire(2)).toEqual([]);
  return { effects: fire(3), scope };
}

const strategy = {
  verdict: 'done' as const,
  summary: 'Repair form fixture',
  feedback: null,
  strategy: {
    summary: 'Keep raw model',
    slices: [{ title: 'form', acceptance: 'values preserved' }],
  },
};

function rejects(state: RunState) {
  for (let i = 0; i < 3; i++) {
    code(state);
    step(state);
    review(state, [finding()]);
    if (i !== 2) step(state);
  }
}

export function progressFirst() {
  const db = temporaryStorage();
  try {
    let state = setup('enforce');
    const { effects, scope } = failures(state);
    expect(effects).toEqual([
      { kind: 'stop_attempt', run: state.run.id, group: 'group-1', seq: scope.attemptSeq },
    ]);
    expect(group(state).rejections).toEqual({});
    const exit = {
      kind: 'attempt_exited' as const,
      group: 'group-1',
      seq: scope.attemptSeq,
      exit: {
        usage: { inputTokens: 10, outputTokens: 1 },
        failure: null,
        sessionId: null,
        outsideChanges: [],
        writerTreeExited: false,
        writerElapsedMs: 50,
      },
    };
    for (let boot = 0; boot < 2; boot++) {
      db.runs.saveRun(state);
      state = db.runs.loadRun(state.run.id)!;
      transition(state, { kind: 'interrupted' }, 1800);
      transition(state, exit, 1800);
      expect(step(state, 1800)).toEqual([]);
      expect(group(state).singleUnit!.admissions).toHaveLength(1);
    }
    transition(state, { kind: 'unit_writer_exited', scope, elapsedMs: 50 }, 1810);
    expect(step(state, 1820)).toHaveLength(1);
    const planner = runningAttempt(state);
    expect(planner.input.review?.role).toBe('recovery');
    expect(JSON.stringify(planner.input.continuationEnvelope?.records)).toContain('receipt:2');
    expect(group(state).singleUnit!.continuation?.continuations).toBe(1);
    expect(group(state).singleUnit!.spentMs).toBe(50);
    complete(state, strategy);
    step(state);
    expect(runningAttempt(state).specialist).toBe('coder');
    rejects(state);
    expect(group(state)).toMatchObject({
      status: 'needs_human',
      humanOnly: 'review_cycle',
      rejections: { review: 3 },
    });
    expect(group(state).attempts.filter((a) => a.input.review?.role === 'recovery')).toHaveLength(
      1,
    );
  } finally {
    db.database.close();
  }
}

export function reviewFirst() {
  const state = setup('enforce');
  rejects(state);
  step(state);
  complete(state, strategy);
  step(state);
  expect(runningAttempt(state).specialist).toBe('strong');
  const { effects } = failures(state);
  expect(effects.map((e) => e.kind)).toEqual(['stop_attempt']);
  expect(group(state)).toMatchObject({
    status: 'needs_human',
    reason: 'implementation_continuation: recovery_used',
    rejections: { review: 3 },
  });
  expect(step(state)).toEqual([]);
}
