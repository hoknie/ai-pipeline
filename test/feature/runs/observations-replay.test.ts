import { describe, expect, it } from 'vitest';
import {
  emptyObservations,
  reduceObservation,
} from '../../../src/feature/runs/machine/observations/reduce.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import type { AgentObservation, ObservationKind } from '../../../src/feature/agents/types/index.ts';
import { observation } from './verification/helpers.ts';
import { observationsView } from '../../../src/presentation/ipc/views/observations/attempt.ts';

function replay() {
  const o = emptyObservations('epoch-1');
  const ordinals = { daemon: 0, claude: 0 };
  return {
    o,
    emit(
      kind: ObservationKind,
      boundary: AgentObservation['boundary'],
      at: number | null,
      span?: number,
      waiting = false,
      epoch = 'epoch-1',
      value?: number,
    ) {
      const source = [
        'tool',
        'inference',
        'network',
        'read',
        'write',
        'input_tokens',
        'output_tokens',
        'compaction',
      ].includes(kind)
        ? ('claude' as const)
        : ('daemon' as const);
      const stamp = {
        epoch,
        at,
        fact: {
          v: 1 as const,
          parser: 1 as const,
          source,
          ordinal: ++ordinals[source],
          kind,
          boundary,
          ...(span === undefined ? {} : { span }),
          ...(['tool', 'check'].includes(kind) ? { waiting } : {}),
          ...(value === undefined ? {} : { value }),
        },
      };
      reduceObservation(o, stamp);
      return stamp;
    },
  };
}

describe('bounded explainable observation replay', () => {
  it('does not extend a process with an unknown end through an unrelated check or restart', () => {
    const { o, emit } = replay();
    emit('process', 'begin', 10);
    emit('process', 'end', null);
    emit('check', 'begin', 20, 1);
    emit('check', 'end', 100, 1);
    emit('output', 'point', 1, undefined, false, 'epoch-2');
    expect(o.durations.process).toBeUndefined();
    expect(o.durations.check).toBe(80);
    expect(o.open).toEqual([]);
    expect(o.coverage).toBe('partial');
  });

  it('exposes bounded source-specific missing ranges and interval provenance', () => {
    const o = emptyObservations('source-clock');
    const fact = {
      v: 1 as const,
      parser: 1 as const,
      source: 'claude' as const,
      ordinal: 1,
      kind: 'tool' as const,
      boundary: 'begin' as const,
      span: 1,
      waiting: true,
    };
    reduceObservation(o, { epoch: 'source-clock', at: 10, fact });
    reduceObservation(o, {
      epoch: 'source-clock',
      at: 40,
      fact: { ...fact, ordinal: 3, boundary: 'end' },
    });
    expect(o.sources?.claude).toMatchObject({
      coverage: 'partial',
      gaps: 2,
      missingOrdinals: [{ epoch: 'source-clock', first: 2, last: 2 }],
    });
    expect(o.sources?.daemon).toBeUndefined();
    expect(o.events.every((e) => e.source === 'claude' && e.parser === 1)).toBe(true);
    // A skipped ordinal may hide an end; only the following intact span is measured.
    expect(o.intervals).toEqual([]);
    reduceObservation(o, { epoch: 'source-clock', at: 50, fact: { ...fact, ordinal: 4, span: 2 } });
    reduceObservation(o, {
      epoch: 'source-clock',
      at: 70,
      fact: { ...fact, ordinal: 5, span: 2, boundary: 'end' },
    });
    expect(o.intervals).toContainEqual({
      epoch: 'source-clock',
      kind: 'wait',
      start: 50,
      end: 70,
      sources: ['claude'],
    });
    for (let ordinal = 7; ordinal < 200; ordinal += 2)
      reduceObservation(o, {
        epoch: 'source-clock',
        at: ordinal + 100,
        fact: { v: 1, parser: 1, source: 'claude', ordinal, kind: 'read', boundary: 'point' },
      });
    expect(o.sources?.claude?.missingOrdinals).toHaveLength(16);
    expect(o.sources?.claude?.omittedRanges).toBeGreaterThan(0);
    expect(JSON.stringify(o).length).toBeLessThan(65536);
  });

  it('does not persist unknown runtime names or malicious extra fields', () => {
    const o = emptyObservations('epoch-1');
    reduceObservation(o, {
      epoch: 'epoch-1',
      at: 1,
      fact: {
        v: 1,
        parser: 1,
        source: 'daemon',
        ordinal: 1,
        kind: '/private/secret-path',
        boundary: 'point',
        argv: 'Bearer secret',
      } as never,
    });
    expect(JSON.stringify(o)).not.toMatch(/private|secret|Bearer|argv/);
    expect(o.coverage).toBe('partial');
    expect(o.events).toEqual([]);
  });
  it('distinguishes prepare, process, output, stop and exit; nested waits form a 40ms union', () => {
    const { o, emit } = replay();
    emit('queue', 'begin', 0);
    emit('queue', 'end', 2);
    emit('prepare', 'begin', 2);
    emit('prepare', 'end', 8);
    emit('process', 'begin', 8);
    emit('tool', 'begin', 10, 1, true);
    emit('tool', 'begin', 20, 2, true);
    emit('check', 'begin', 25, 3, true);
    emit('check', 'end', 35, 3);
    emit('tool', 'end', 40, 1);
    emit('tool', 'end', 50, 2);
    emit('output', 'point', 51);
    emit('stop', 'point', 55);
    emit('process', 'end', 80);
    expect(o.durations).toMatchObject({
      queue: 2,
      prepare: 6,
      process: 72,
      tool: 40,
      check: 10,
      wait: 40,
    });
    expect(o.durations.inference).toBeUndefined();
    expect(o.durations.network).toBeUndefined();
    expect(o.activity.output).toBe(1);
    expect(o.activity.stop).toBe(1);
    expect(o.progress).toEqual([]);
  });

  it('never turns a long successful check or silent process into inference', () => {
    const { o, emit } = replay();
    emit('process', 'begin', 0);
    emit('check', 'begin', 10, 1);
    emit('check', 'end', 1_000_010, 1);
    emit('process', 'end', 2_000_000);
    expect(o.durations.check).toBe(1_000_000);
    expect(o.durations.wait).toBeUndefined();
    expect(o.durations.inference).toBeUndefined();
    emit('inference', 'begin', 2_000_001);
    emit('inference', 'end', 3_000_001);
    expect(o.durations.inference).toBe(1_000_000);
  });

  it('deduplicates ordinals, marks missing timestamps, reversed clocks and restart gaps', () => {
    const { o, emit } = replay();
    emit('process', 'begin', 10);
    const point = emit('output', 'point', 20);
    reduceObservation(o, point);
    expect(o.activity.output).toBe(1);
    emit('tool', 'end', null, 99);
    emit('process', 'end', 1, undefined, false, 'epoch-2');
    expect(o.durations.process).toBe(10);
    expect(o.coverage).toBe('partial');
    expect(o.open).toEqual([]);
    const restored = structuredClone(o);
    emit('process', 'end', 999, undefined, false, 'epoch-1');
    expect(o).toEqual(restored);
    expect(o.gaps).toBeGreaterThan(0);
    expect(Object.values(o.durations).every((n) => n! >= 0)).toBe(true);
  });

  it('replays 426 activity calls without claiming progress and keeps bounded details', () => {
    const { o, emit } = replay();
    for (let i = 0; i < 426; i++) emit(i < 187 ? 'read' : i < 289 ? 'write' : 'output', 'point', i);
    emit('context_full', 'point', 427);
    emit('input_tokens', 'point', 428, undefined, false, 'epoch-1', 100);
    emit('input_tokens', 'point', 429, undefined, false, 'epoch-1', 100);
    expect(o.activity).toMatchObject({ read: 187, write: 102, input_tokens: 100, context_full: 1 });
    expect(o.events).toHaveLength(128);
    expect(o.dropped).toBeGreaterThan(0);
    expect(JSON.stringify(o).length).toBeLessThan(65536);
    expect(o.progress).toEqual([]);
    expect(o.activity.compaction).toBeUndefined();
    expect(o.coverage).toBe('partial');
  });

  it('keeps collection opt-in, scope exact, and returns no control effects', () => {
    const { state, attempt } = observation();
    const stamp = {
      epoch: 'epoch-1',
      at: 10,
      fact: {
        v: 1 as const,
        parser: 1 as const,
        source: 'daemon' as const,
        ordinal: 1,
        kind: 'output' as const,
        boundary: 'point' as const,
      },
    };
    const event = {
      kind: 'attempt_observation' as const,
      group: 'group-1',
      seq: attempt.seq,
      stamp,
    };
    const before = structuredClone(state);
    expect(transition(state, event, 2000)).toEqual([]);
    expect(state).toEqual(before);
    state.run.progressObservations = { v: 1 };
    const model = attempt.model;
    expect(transition(state, event, 2000)).toEqual([]);
    expect(attempt.model).toBe(model);
    expect(attempt.status).toBe('running');
    expect(observationsView(state, 'group-1').status).toBe('observed');
    expect(() => observationsView(state, 'other')).toThrow('scope');
    expect(() => observationsView(state, 'group-1', 999)).toThrow('scope');
    const view = observationsView(state, 'group-1');
    view.observations!.events.length = 0;
    expect(attempt.observations!.events).toHaveLength(1);
  });

  it('accepts only fresh terminal receipts, counting a same-input rerun as activity', () => {
    const { state, attempt, start, completion } = observation();
    state.run.progressObservations = { v: 1 };
    attempt.observations = emptyObservations('epoch-1');
    transition(state, { kind: 'verification_started', start }, 1600);
    const event = {
      kind: 'verification_finished' as const,
      id: start.id,
      scope: start,
      completion,
    };
    transition(state, event, 1700);
    transition(state, event, 1700);
    expect(attempt.observations.progress).toEqual([{ kind: 'receipt', ref: 'receipt:0' }]);
    const second = {
      ...start,
      id: 'receipt-2',
      logRef: 'log-2',
      provenance: { channel: 'daemon' as const, invocationId: 'invocation-2', eventId: 'start-2' },
    };
    transition(state, { kind: 'verification_started', start: second }, 1800);
    const repeat = {
      kind: 'verification_finished' as const,
      id: second.id,
      scope: second,
      completion: { ...completion, eventId: 'exit-2', logRef: second.logRef },
    };
    transition(state, repeat, 1900);
    transition(state, repeat, 1900);
    expect(attempt.observations.activity.repeated_check).toBe(1);
    expect(attempt.observations.progress).toHaveLength(1);
  });
});
