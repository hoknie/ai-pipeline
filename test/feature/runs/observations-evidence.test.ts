import { describe, expect, it } from 'vitest';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { emptyObservations } from '../../../src/feature/runs/machine/observations/reduce.ts';
import { observation } from './verification/helpers.ts';
import {
  atReview,
  code,
  review,
  finding,
  group,
  step,
  runningAttempt,
  report,
} from './review/helpers.ts';
import { temporaryStorage } from '../storage.ts';
import type {
  VerificationStart,
  VerificationCompletion,
} from '../../../src/feature/runs/types/verification/receipt.ts';

describe('progress is derived only from accepted canonical records', () => {
  it('records canonical receipts and accepted handoff without any clock or adapter fact', () => {
    const f = observation();
    f.state.run.progressObservations = { v: 1 };
    transition(f.state, { kind: 'verification_started', start: f.start }, 1600);
    transition(
      f.state,
      { kind: 'verification_finished', id: f.start.id, scope: f.start, completion: f.completion },
      1700,
    );
    expect(f.attempt.observations?.progress).toEqual([{ kind: 'receipt', ref: 'receipt:0' }]);
    expect(f.attempt.observations?.coverage).toBe('partial');
    expect(f.attempt.observations?.durations).toEqual({});
    const state = atReview();
    state.run.progressObservations = { v: 1 };
    review(state, [finding('clockless-finding')]);
    step(state);
    const attempt = runningAttempt(state);
    code(state);
    expect(attempt.observations?.progress).toEqual([
      { kind: 'handoff', ref: `attempt:${attempt.seq}` },
    ]);
  });

  it('deduplicates canonical receipt and ack evidence even when retention omitted the details', () => {
    const f = observation();
    f.state.run.progressObservations = { v: 1 };
    const o = (f.attempt.observations = emptyObservations('quota'));
    o.progress = Array.from({ length: 128 }, (_, i) => ({ kind: 'receipt', ref: `omitted:${i}` }));
    transition(f.state, { kind: 'verification_started', start: f.start }, 1600);
    const event = {
      kind: 'verification_finished' as const,
      id: f.start.id,
      scope: f.start,
      completion: f.completion,
    };
    transition(f.state, event, 1700);
    expect(o.dropped).toBe(1);
    const before = structuredClone(o);
    transition(f.state, event, 1701);
    expect(o).toEqual(before);
    const state = atReview();
    state.run.progressObservations = { v: 1 };
    review(state, [finding('quota-finding')]);
    step(state);
    const attempt = runningAttempt(state);
    attempt.observations = emptyObservations('quota');
    attempt.observations.progress = structuredClone(before.progress);
    code(state);
    const after = structuredClone(attempt.observations);
    transition(
      state,
      { kind: 'commit_succeeded', group: group(state).slug, seq: attempt.seq },
      3000,
    );
    expect(attempt.observations).toEqual(after);
    expect(after.dropped).toBe(1);
  });

  it('distinguishes a new receipt, a same-input repeat, a changed cause and a verified recovery', () => {
    const f = observation();
    f.state.run.progressObservations = { v: 1 };
    f.attempt.observations = emptyObservations('evidence');
    const run = (index: number, exitCode: number, digest: string, cause?: string) => {
      const start: VerificationStart = {
        ...f.start,
        id: `r${index}`,
        logRef: `l${index}`,
        before: { ...f.start.before, digest },
        provenance: { channel: 'daemon', invocationId: `i${index}`, eventId: `s${index}` },
      };
      const completion: VerificationCompletion = {
        ...f.completion,
        exitCode,
        logRef: start.logRef,
        eventId: `e${index}`,
        after: start.before,
        ...(cause ? { failureFingerprint: { parser: 1, digest: cause.repeat(64) } } : {}),
      };
      transition(f.state, { kind: 'verification_started', start }, 1600);
      const event = {
        kind: 'verification_finished' as const,
        id: start.id,
        scope: start,
        completion,
      };
      transition(f.state, event, 1700);
      transition(f.state, event, 1701);
    };
    run(0, 1, 'tree0', 'a');
    run(1, 1, 'tree0', 'a');
    expect(f.attempt.observations.activity.repeated_check).toBe(1);
    // P.6 repeat counters alone never opt an existing run into policy or recovery.
    expect(f.attempt.progressDecision).toBeUndefined();
    expect(f.attempt.status).toBe('running');
    expect(f.attempt.observations.progress).toHaveLength(1);
    run(2, 1, 'tree0', 'b');
    expect(f.attempt.observations.progress).toContainEqual({
      kind: 'check_changed',
      ref: 'receipt:2',
    });
    run(3, 0, 'tree1');
    expect(f.attempt.observations.progress).toContainEqual({
      kind: 'check_changed',
      ref: 'receipt:3',
    });
    expect(f.attempt.observations.progress.filter((p) => p.kind === 'receipt')).toHaveLength(3);
  });

  it('does not compare stale or incompatible check definitions or invent an unknown cause fingerprint', () => {
    const f = observation();
    f.state.run.progressObservations = { v: 1 };
    f.attempt.observations = emptyObservations('evidence');
    transition(f.state, { kind: 'verification_started', start: f.start }, 1600);
    transition(
      f.state,
      {
        kind: 'verification_finished',
        id: f.start.id,
        scope: f.start,
        completion: {
          ...f.completion,
          exitCode: 1,
          after: { ...f.start.before, digest: 'changed-during-command' },
        },
      },
      1700,
    );
    expect(f.attempt.observations.progress).toEqual([]);
    const second = {
      ...f.start,
      id: 'second',
      logRef: 'log-2',
      provenance: { channel: 'daemon' as const, invocationId: 'i2', eventId: 's2' },
    };
    transition(f.state, { kind: 'verification_started', start: second }, 1800);
    transition(
      f.state,
      {
        kind: 'verification_finished',
        id: second.id,
        scope: second,
        completion: { ...f.completion, logRef: second.logRef, eventId: 'e2' },
      },
      1900,
    );
    expect(f.attempt.observations.progress).toEqual([{ kind: 'receipt', ref: 'receipt:1' }]);
    expect(f.state.verificationReceipts![0]!.completion!.failureFingerprint).toBeUndefined();
    const foreign = { ...second, id: 'foreign', stepId: 'other' };
    expect(() =>
      transition(f.state, { kind: 'verification_started', start: foreign }, 2000),
    ).toThrow('fence');
  });

  it('records implementation handoff and finding closure only after exact git ack, including SQLite replay', () => {
    const storage = temporaryStorage();
    try {
      let state = atReview();
      state.run.progressObservations = { v: 1 };
      const rejected = runningAttempt(state);
      rejected.observations = emptyObservations('review');
      review(state, [finding('stable-F')]);
      expect(rejected.observations.progress).toEqual([]);
      step(state);
      const implementation = runningAttempt(state);
      implementation.observations = emptyObservations('implementation');
      code(state);
      expect(implementation.observations.progress).toEqual([
        { kind: 'handoff', ref: `attempt:${implementation.seq}` },
      ]);
      step(state);
      const reviewer = runningAttempt(state);
      reviewer.observations = emptyObservations('review2');
      report(state, {
        verdict: 'done',
        summary: 'Verified repair',
        feedback: null,
        review: {
          findings: [],
          resolved: [{ id: 'stable-F', evidence: 'Verified canonical regression fixture' }],
        },
      });
      const event = {
        kind: 'attempt_exited' as const,
        group: group(state).slug,
        seq: reviewer.seq,
        exit: { sessionId: 'review-session', usage: null, failure: null, outsideChanges: [] },
      };
      transition(state, event, 3000);
      expect(reviewer.observations.progress).toEqual([]);
      storage.runs.saveRun(state);
      state = storage.runs.loadRun(state.run.id)!;
      const kept = group(state).attempts.find((a) => a.seq === reviewer.seq)!;
      const ack = {
        kind: 'commit_succeeded' as const,
        group: group(state).slug,
        seq: reviewer.seq,
      };
      transition(state, ack, 3001);
      expect(kept.observations!.progress).toEqual([
        { kind: 'finding_closed', ref: `attempt:${reviewer.seq}:resolved:0` },
      ]);
      transition(state, ack, 3002);
      transition(state, event, 3003);
      expect(kept.observations!.progress).toHaveLength(1);
      expect(group(state).attempts.filter((a) => a.stepId === 'code')).toHaveLength(2);
    } finally {
      storage.database.close();
    }
  });
});
