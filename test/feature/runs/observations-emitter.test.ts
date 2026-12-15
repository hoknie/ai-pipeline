import { expect, it, vi } from 'vitest';
import { observationEmitter } from '../../../src/feature/runs/services/effects/observations/emit.ts';
import { transition, type Event } from '../../../src/feature/runs/machine/index.ts';
import type { RunState } from '../../../src/feature/runs/types/index.ts';
import { observation } from './verification/helpers.ts';
import { temporaryStorage } from '../storage.ts';

function buffered(state: RunState, epoch = 'clock') {
  const jobs: (() => Promise<unknown>)[] = [];
  const events: Event[] = [];
  let at = 100;
  const serial = vi.fn((job: () => Promise<unknown>) => {
    jobs.push(job);
    return Promise.resolve();
  });
  const deps = {
    observationClock: { epoch, now: () => at++ },
    context: {
      serial,
      apply: async (_state: RunState, event: Event) => {
        events.push(event);
        transition(state, event, 1000);
      },
    },
  };
  return {
    deps,
    serial,
    jobs,
    events,
    setAt: (value: number) => {
      at = value;
    },
  };
}

it('does not extend a process past a lost exit through unrelated check telemetry and restart', async () => {
  const store = temporaryStorage();
  try {
    const { state, attempt } = observation();
    state.run.progressObservations = { v: 1 };
    const h = buffered(state);
    const emitter = observationEmitter(h.deps as never, state, {
      run: state.run.id,
      group: 'group-1',
      seq: attempt.seq,
    });
    emitter.boundary('process', 'begin');
    emitter.boundary('check', 'begin', 1);
    await h.jobs.shift()!();
    await Promise.resolve();
    h.setAt(200);
    for (let i = 0; i < 128; i++) emitter.boundary('output', 'point');
    h.setAt(500);
    emitter.boundary('process', 'end');
    await h.jobs.shift()!();
    await Promise.resolve();
    expect(attempt.observations?.open.some((span) => span.kind === 'process')).toBe(false);
    h.setAt(9000);
    emitter.boundary('check', 'end', 1);
    await h.jobs.shift()!();
    store.runs.saveRun(state);
    const restored = store.runs.loadRun(state.run.id)!;
    const restarted = buffered(restored, 'after-restart');
    observationEmitter(restarted.deps as never, restored, {
      run: state.run.id,
      group: 'group-1',
      seq: attempt.seq,
    }).boundary('output', 'point');
    await restarted.jobs.shift()!();
    const observed = restored.groups[0]!.attempts.find((a) => a.seq === attempt.seq)!.observations!;
    expect(observed.coverage).toBe('partial');
    expect(observed.durations.process).toBeUndefined();
    expect(observed.intervals.filter((span) => span.kind === 'process')).toEqual([]);
    expect(observed.open).toEqual([]);
    expect(observed.retiredEpochs).toContain('clock');
    expect(observed.sources?.daemon?.dropped).toBeGreaterThan(0);
  } finally {
    store.database.close();
  }
});

it('bounds queued facts before serial, preserves reception stamps and accounts for losses', async () => {
  const { state, attempt } = observation();
  state.run.progressObservations = { v: 1 };
  const h = buffered(state);
  const emitter = observationEmitter(h.deps as never, state, {
    run: state.run.id,
    group: 'group-1',
    seq: attempt.seq,
  });
  for (let i = 0; i < 10_000; i++) emitter.boundary('output', 'point');
  expect(h.serial).toHaveBeenCalledTimes(1);
  expect(h.jobs).toHaveLength(1);
  await h.jobs.shift()!();
  const event = h.events[0]!;
  expect(event.kind).toBe('attempt_observation');
  if (event.kind !== 'attempt_observation') throw new Error('unexpected event');
  expect(event.stamp.at).toBe(100);
  expect(event.batch).toHaveLength(128);
  expect(event.batch?.at(-1)).toMatchObject({
    at: 10099,
    fact: { kind: 'telemetry_loss', value: 9872, ordinal: 10000 },
  });
  expect(attempt.observations?.activity.output).toBe(128);
  expect(attempt.observations?.sources?.daemon).toMatchObject({
    coverage: 'partial',
    dropped: 9873,
  });
  expect(h.events).toHaveLength(1);
});

it('attributes run enqueue only to first admission, not a later group or restart', async () => {
  const { state, attempt } = observation();
  state.run.progressObservations = { v: 1, enqueued: { epoch: 'clock', at: 10 } };
  const second = structuredClone(state.groups[0]!);
  second.slug = 'group-2';
  state.groups.push(second);
  const h = buffered(state);
  observationEmitter(h.deps as never, state, {
    run: state.run.id,
    group: 'group-1',
    seq: attempt.seq,
  });
  observationEmitter(h.deps as never, state, {
    run: state.run.id,
    group: 'group-2',
    seq: attempt.seq,
  });
  await h.jobs.shift()!();
  expect(attempt.observations?.durations.queue).toBe(90);
  expect(second.attempts.at(-1)?.observations?.durations.queue).toBeUndefined();
  const restarted = structuredClone(state);
  const after = buffered(restarted, 'restart');
  observationEmitter(after.deps as never, restarted, {
    run: state.run.id,
    group: 'group-2',
    seq: attempt.seq,
  });
  expect(after.jobs).toHaveLength(0);
});

it('keeps a postponed enqueue across clock restart partial instead of inventing queue duration', async () => {
  const { state, attempt } = observation();
  state.run.progressObservations = { v: 1, enqueued: { epoch: 'old-clock', at: 9000 } };
  const h = buffered(state, 'new-clock');
  observationEmitter(h.deps as never, state, {
    run: state.run.id,
    group: 'group-1',
    seq: attempt.seq,
  });
  await h.jobs.shift()!();
  expect(attempt.observations?.coverage).toBe('partial');
  expect(attempt.observations?.durations.queue).toBeUndefined();
  expect(attempt.observations?.gaps).toBeGreaterThan(0);
});
