import { expect, it, vi } from 'vitest';
import { RunEngine } from '../../../src/feature/runs/services/engine.ts';
import type { RunStates } from '../../../src/feature/runs/services/states.ts';
import type { RunState } from '../../../src/feature/runs/types/index.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { observation } from './verification/helpers.ts';
import { temporaryStorage } from '../storage.ts';
import { setup, failures } from './progress-recovery-helpers.ts';
import type { Event } from '../../../src/feature/runs/machine/events.ts';

function engineFor(state: RunState, write: (state: RunState) => void = vi.fn()) {
  const callbacks = {
    queue: vi.fn(),
    notify: vi.fn(),
    observe: vi.fn(),
    probe: vi.fn(),
    publish: vi.fn(),
    perform: vi.fn(),
  };
  const engine = new RunEngine({
    states: { write, all: () => [state] } as unknown as RunStates,
    now: () => 1700,
    wakeMarginMs: 0,
    queue: { runChanged: callbacks.queue } as never,
    observe: { request: callbacks.observe } as never,
    notify: { runChanged: callbacks.notify },
    publish: { runSaved: callbacks.publish } as never,
    network: () => ({ up: true }) as never,
  });
  engine.attach({ perform: callbacks.perform, busy: () => false, stopAll: async () => {} });
  engine.attachProbes({ request: callbacks.probe });
  const schedule = vi.spyOn(engine, 'schedule');
  return { engine, callbacks, schedule, write };
}

it('cannot stop a writer or retain a recovery intent before its threshold receipt is durable', async () => {
  const state = setup('enforce');
  let edge!: Event;
  failures(state, (event) => {
    edge = event;
  });
  const before = structuredClone(state);
  const { engine, callbacks } = engineFor(state, () => {
    throw new Error('disk full');
  });
  await expect(engine.apply(state, edge)).rejects.toThrow('disk full');
  expect(state).toEqual(before);
  expect(callbacks.perform).not.toHaveBeenCalled();
});

it('saves physical output without waking scheduler or any controlling subscriber', async () => {
  const { state, attempt } = observation();
  state.run.progressObservations = { v: 1 };
  const before = structuredClone(state);
  const { engine, callbacks, schedule, write } = engineFor(state);
  await engine.apply(state, {
    kind: 'attempt_observation',
    group: 'group-1',
    seq: attempt.seq,
    stamp: {
      epoch: 'physical',
      at: 10,
      fact: {
        v: 1,
        parser: 1,
        source: 'daemon',
        ordinal: 1,
        kind: 'output',
        boundary: 'point',
      },
    },
  });
  expect(attempt.observations?.activity.output).toBe(1);
  expect(write).toHaveBeenCalledOnce();
  expect(callbacks.publish).toHaveBeenCalledOnce();
  for (const key of ['queue', 'notify', 'observe', 'probe', 'perform'] as const)
    expect(callbacks[key]).not.toHaveBeenCalled();
  expect(schedule).not.toHaveBeenCalled();
  delete attempt.observations;
  expect(state).toEqual(before);
});

it('rolls receipt and canonical evidence back together on write failure, including durable reload', async () => {
  const store = temporaryStorage();
  try {
    const { state, attempt, start, completion } = observation();
    state.run.progressObservations = { v: 1 };
    transition(state, { kind: 'verification_started', start }, 1600);
    store.runs.saveRun(state);
    const before = structuredClone(state);
    const write = vi.fn((_state: RunState): void => {
      throw new Error('disk full');
    });
    const { engine } = engineFor(state, write);
    const event = {
      kind: 'verification_finished' as const,
      id: start.id,
      scope: start,
      completion,
    };
    await expect(engine.apply(state, event)).rejects.toThrow('disk full');
    expect(state).toEqual(before);
    expect(attempt.observations).toBeUndefined();
    const loaded = store.runs.loadRun(state.run.id)!;
    expect(loaded.verificationReceipts?.[0]?.completion).toBeNull();
    expect(loaded.groups[0]?.attempts.at(-1)?.observations).toBeUndefined();
    write.mockImplementation(() => store.runs.saveRun(state));
    await engine.apply(state, event);
    expect(attempt.observations?.progress).toEqual([{ kind: 'receipt', ref: 'receipt:0' }]);
    await engine.apply(state, event);
    expect(attempt.observations?.progress).toHaveLength(1);
  } finally {
    store.database.close();
  }
});
