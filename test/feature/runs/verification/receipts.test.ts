import { describe, expect, it } from 'vitest';
import { transition } from '../../../../src/feature/runs/machine/index.ts';
import { temporaryStorage } from '../../storage.ts';
import { observation } from './helpers.ts';
import { verificationReceiptFreshness } from '../../../../src/feature/runs/types/verification/freshness.ts';

function reordered<T>(value: T): T {
  if (Array.isArray(value)) return value.map(reordered) as T;
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([key, item]) => [key, reordered(item)]),
    ) as T;
  return value;
}

describe('daemon verification receipt events', () => {
  it('replays structurally equal reordered start/completion fields but preserves argv order', () => {
    const { state, start, completion } = observation();
    transition(state, { kind: 'verification_started', start }, 1600);
    expect(() =>
      transition(state, { kind: 'verification_started', start: reordered(start) }, 1600),
    ).not.toThrow();
    expect(() =>
      transition(
        state,
        {
          kind: 'verification_started',
          start: { ...start, argv: [...start.argv].reverse() },
        },
        1600,
      ),
    ).toThrow('approved catalog');
    const event = {
      kind: 'verification_finished' as const,
      id: start.id,
      scope: start,
      completion,
    };
    transition(state, event, 1700);
    expect(() =>
      transition(state, { ...event, completion: reordered(completion) }, 1800),
    ).not.toThrow();
    expect(state.verificationReceipts).toHaveLength(1);
  });

  it.each(['inputRev', 'scope'] as const)('rejects a start with foreign %s', (key) => {
    const { state, start } = observation();
    expect(() =>
      transition(
        state,
        {
          kind: 'verification_started',
          start: { ...start, [key]: key === 'scope' ? 'target' : 'old' },
        },
        1600,
      ),
    ).toThrow(key === 'scope' ? 'approved catalog' : 'fence');
    expect(state.verificationReceipts).toBeUndefined();
  });

  it('refuses completion when both saved receipt and submitted context share an old input revision', () => {
    const { state, attempt, start, completion } = observation();
    transition(state, { kind: 'verification_started', start }, 1600);
    attempt.input.review!.revision!.round++;
    expect(() =>
      transition(
        state,
        {
          kind: 'verification_finished',
          id: start.id,
          scope: start,
          completion,
        },
        1700,
      ),
    ).toThrow('fence');
    expect(state.verificationReceipts![0]!.status).toBe('running');
  });

  it('classifies proven during-command drift as stale without rewriting the unknown outcome', () => {
    const { state, start, completion } = observation();
    transition(state, { kind: 'verification_started', start }, 1600);
    completion.after = { ...start.before, digest: 'edited-during-command' };
    transition(
      state,
      {
        kind: 'verification_finished',
        id: start.id,
        scope: start,
        completion,
      },
      1700,
    );
    const receipt = state.verificationReceipts![0]!;
    const saved = structuredClone(receipt);
    expect(receipt.status).toBe('unknown');
    expect(verificationReceiptFreshness(receipt, completion.after, [start.logRef])).toEqual({
      status: 'stale',
      reasons: ['inputs-changed'],
    });
    expect(receipt).toEqual(saved);
  });

  it('persists start and completion, replays exact events without duplicate IDs or command effects', () => {
    const { state, start, completion } = observation();
    const store = temporaryStorage();
    try {
      expect(transition(state, { kind: 'verification_started', start }, 1600)).toEqual([]);
      store.runs.saveRun(state);
      const loaded = store.runs.loadRun(state.run.id)!;
      expect(loaded.verificationReceipts?.[0]?.status).toBe('running');
      transition(loaded, { kind: 'verification_started', start }, 1600);
      const event = {
        kind: 'verification_finished' as const,
        id: start.id,
        scope: start,
        completion,
      };
      expect(transition(loaded, event, 1700)).toEqual([]);
      store.runs.saveRun(loaded);
      const restarted = store.runs.loadRun(state.run.id)!;
      expect(restarted.verificationReceipts?.[0]?.status).toBe('passed');
      transition(restarted, event, 1800);
      expect(restarted.verificationReceipts).toHaveLength(1);
      expect(restarted.verificationReceipts?.[0]?.completion).toEqual(completion);
      expect(() =>
        transition(restarted, { ...event, completion: { ...completion, exitCode: 3 } }, 1800),
      ).toThrow('conflicting verification completion');
      expect(restarted.verificationReceipts?.[0]?.status).toBe('passed');
    } finally {
      store.database.close();
    }
  });

  it('rejects stale generations, foreign scope, invocation conflicts and worker-selected definitions', () => {
    const { state, start, completion } = observation();
    expect(() =>
      transition(
        state,
        { kind: 'verification_started', start: { ...start, generation: 999 } },
        1600,
      ),
    ).toThrow('fence');
    expect(() =>
      transition(
        state,
        { kind: 'verification_started', start: { ...start, argv: ['true'] } },
        1600,
      ),
    ).toThrow('approved catalog');
    transition(state, { kind: 'verification_started', start }, 1600);
    expect(() =>
      transition(state, { kind: 'verification_started', start: { ...start, id: 'other' } }, 1600),
    ).toThrow('conflicting verification invocation');
    expect(() =>
      transition(
        state,
        {
          kind: 'verification_finished',
          id: start.id,
          scope: { ...start, groupId: 'other' },
          completion,
        },
        1700,
      ),
    ).toThrow('fence');
    expect(state.verificationReceipts?.[0]?.status).toBe('running');
  });

  it('never finalizes a changed source or a missing log as passed', () => {
    for (const completionChange of [
      { after: null },
      { logRef: null },
      { logComplete: false },
      { after: { ...observation().start.before, digest: 'changed' } },
    ]) {
      const { state, start, completion } = observation();
      transition(state, { kind: 'verification_started', start }, 1600);
      transition(
        state,
        {
          kind: 'verification_finished',
          id: start.id,
          scope: start,
          completion: { ...completion, ...completionChange },
        },
        1700,
      );
      expect(state.verificationReceipts?.[0]?.status).toBe('unknown');
    }
  });

  it('keeps unique invocation identity in SQLite and cascades metadata when the run is removed', () => {
    const { state, start } = observation();
    const store = temporaryStorage();
    try {
      transition(state, { kind: 'verification_started', start }, 1600);
      store.runs.saveRun(state);
      const duplicate = structuredClone(state.verificationReceipts![0]!);
      duplicate.id = 'other-id';
      state.verificationReceipts!.push(duplicate);
      expect(() => store.runs.saveRun(state)).toThrow('UNIQUE');
      expect(store.runs.loadRun(state.run.id)!.verificationReceipts).toHaveLength(1);
      store.database.prepare('DELETE FROM runs WHERE id = ?').run(state.run.id);
      expect(
        store.database.prepare('SELECT count(*) AS n FROM verification_receipts').get(),
      ).toEqual({ n: 0 });
    } finally {
      store.database.close();
    }
  });
});
