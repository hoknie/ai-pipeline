import { describe, expect, it, vi } from 'vitest';
import type { ProcessExit } from '../../../src/feature/agents/services/index.ts';
import { dispatch, transition, type Event } from '../../../src/feature/runs/machine/index.ts';
import {
  finishAttempt,
  finishWriterOutside,
} from '../../../src/feature/runs/services/effects/conversations/outcome.ts';
import type { AttemptParts } from '../../../src/feature/runs/services/effects/attempts.ts';
import type { EffectDependencies } from '../../../src/feature/runs/services/effects/context.ts';
import { OutsideChanges } from '../../../src/feature/runs/services/effects/outside.ts';
import { createRun, singleUnitScope } from '../../../src/feature/runs/types/index.ts';
import { temporaryStorage } from '../storage.ts';
import { config, finish } from './helpers.ts';
import { CONFIG } from './review/helpers.ts';

function fixture() {
  const state = createRun({
    id: 'unit00000001',
    repository: '/repo',
    pipeline: 'feature',
    number: 1,
    config: config(CONFIG),
    baseCommit: 'abc',
    dirtyWarning: false,
    now: 1000,
    split: false,
    groups: [{ title: 'Group', task: 'implement' }],
    singleUnit: {
      v: 1,
      stepId: 'code',
      unitId: 'parser',
      planRevision: 'p7',
      unitRevision: 'u3',
      inputRev: 'i9',
      budgetMs: 10000,
    },
  });
  dispatch([state], 1000);
  finish(state, 'done', { slug: state.groups[0]!.slug });
  dispatch([state], 1000);
  const group = state.groups[0]!;
  const attempt = group.attempts.at(-1)!;
  const key = { run: state.run.id, group: group.slug, seq: attempt.seq };
  const scope = singleUnitScope(state, group, attempt)!;
  transition(state, { kind: 'unit_spawn_claimed', scope }, 1100);
  const outsideFinish = vi.fn<() => Promise<string[] | null>>().mockResolvedValue([]);
  const parts = {
    outside: { finish: outsideFinish },
    actions: { discardChanges: vi.fn().mockResolvedValue(undefined) },
  } as unknown as AttemptParts;
  const apply = vi.fn(async (_state: unknown, event: Event) => {
    transition(state, event, 2000);
  });
  const deps = {
    context: { apply },
    queue: { onLimitOf: () => 'wait' },
  } as unknown as EffectDependencies;
  const exit: ProcessExit = {
    code: 0,
    signal: null,
    spawnError: null,
    treeExited: false,
    outcome: { sessionId: 'session', usage: null, error: null, denials: [] },
  };
  const deliver = () => finishAttempt(deps, parts, state, group, key, exit, null);
  return { state, group, attempt, key, scope, parts, outsideFinish, apply, exit, deliver };
}

describe('outside observation at the physical writer fence', () => {
  it('retains capture through CLI exit and observes descendants before releasing the outcome', async () => {
    const f = fixture();
    await f.deliver();
    expect(f.outsideFinish).not.toHaveBeenCalled();
    expect(f.group.singleUnit!.admissions[0]!.pendingExit).toMatchObject({
      outsideChangesUnknown: true,
    });
    // The descendant writes after the CLI outcome, before physical proof.
    f.outsideFinish.mockResolvedValue(['late-write.txt']);
    const outside = await finishWriterOutside(f.parts, f.state, f.key);
    transition(
      f.state,
      { kind: 'unit_writer_exited', scope: f.scope, elapsedMs: 100, outside },
      2100,
    );
    expect(f.outsideFinish).toHaveBeenCalledOnce();
    expect(f.attempt.outsideChanges).toEqual(['late-write.txt']);
    expect(f.attempt.outsideChangesUnknown).toBe(false);
    expect(f.group.singleUnit!.admissions[0]!.pendingExit).toBeUndefined();
  });

  it('observes at CLI delivery when physical proof already arrived', async () => {
    const f = fixture();
    transition(f.state, { kind: 'unit_writer_exited', scope: f.scope, elapsedMs: 100 }, 1200);
    f.outsideFinish.mockResolvedValue(['already-stopped.txt']);
    await f.deliver();
    expect(f.outsideFinish).toHaveBeenCalledOnce();
    expect(f.attempt.outsideChanges).toEqual(['already-stopped.txt']);
    expect(f.attempt.outsideChangesUnknown).toBe(false);
  });

  it('never upgrades a stale pending snapshot to complete evidence without final capture', async () => {
    const f = fixture();
    await f.deliver();
    f.group.singleUnit!.admissions[0]!.pendingExit!.outsideChanges = ['stale.txt'];
    f.group.singleUnit!.admissions[0]!.pendingExit!.outsideChangesUnknown = false;
    transition(f.state, { kind: 'unit_writer_exited', scope: f.scope, elapsedMs: 100 }, 2100);
    expect(f.attempt.outsideChanges).toEqual([]);
    expect(f.attempt.outsideChangesUnknown).toBe(true);
  });

  it('retains unknown when capture was lost, including retries of late proof', async () => {
    const f = fixture();
    await f.deliver();
    f.outsideFinish.mockResolvedValueOnce(null).mockResolvedValue([]);
    const outside = await finishWriterOutside(f.parts, f.state, f.key);
    // Persistence rollback may replace nested state objects; cache by durable attempt key.
    f.state.groups = structuredClone(f.state.groups);
    expect(await finishWriterOutside(f.parts, f.state, f.key)).toEqual(outside);
    expect(f.outsideFinish).toHaveBeenCalledOnce();
    transition(
      f.state,
      { kind: 'unit_writer_exited', scope: f.scope, elapsedMs: 100, outside },
      2100,
    );
    expect(f.state.groups[0]!.attempts.at(-1)!.outsideChangesUnknown).toBe(true);
  });

  it('does not consume a baseline when physical proof precedes the pending CLI outcome', async () => {
    const f = fixture();
    expect(await finishWriterOutside(f.parts, f.state, f.key)).toEqual({
      outsideChanges: [],
      outsideChangesUnknown: true,
    });
    expect(f.outsideFinish).not.toHaveBeenCalled();
  });

  it('keeps a reloaded pending outcome unknown when its in-memory baseline was lost', async () => {
    const f = fixture();
    await f.deliver();
    const store = temporaryStorage();
    try {
      store.runs.saveRun(f.state);
      const recovered = store.runs.loadRun(f.state.run.id)!;
      const outside = await finishWriterOutside(
        { outside: new OutsideChanges() },
        recovered,
        f.key,
      );
      expect(outside).toEqual({ outsideChanges: [], outsideChangesUnknown: true });
      transition(
        recovered,
        { kind: 'unit_writer_exited', scope: f.scope, elapsedMs: 100, outside },
        2100,
      );
      expect(recovered.groups[0]!.attempts.at(-1)!.outsideChangesUnknown).toBe(true);
    } finally {
      store.database.close();
    }
  });

  it('retries the identical initial event after save failure without losing outside evidence', async () => {
    const f = fixture();
    f.exit.treeExited = true;
    f.outsideFinish.mockResolvedValueOnce(['original.txt']).mockResolvedValue(null);
    f.apply.mockRejectedValueOnce(new Error('save failed'));
    await expect(f.deliver()).rejects.toThrow('save failed');
    const original = f.apply.mock.calls[0]![1];
    await f.deliver();
    expect(f.apply.mock.calls[1]![1]).toBe(original);
    expect(f.outsideFinish).toHaveBeenCalledOnce();
    expect(f.attempt.outsideChanges).toEqual(['original.txt']);
    expect(f.attempt.outsideChangesUnknown).toBe(false);
    await f.deliver();
    expect(f.apply).toHaveBeenCalledTimes(2);
    expect(f.parts.actions.discardChanges).toHaveBeenCalledOnce();
  });

  it('finalizes retained capture if physical proof wins the race with the first CLI-save retry', async () => {
    const f = fixture();
    f.apply.mockRejectedValueOnce(new Error('save failed'));
    await expect(f.deliver()).rejects.toThrow('save failed');
    expect(f.outsideFinish).not.toHaveBeenCalled();
    transition(f.state, { kind: 'unit_writer_exited', scope: f.scope, elapsedMs: 100 }, 2100);
    f.outsideFinish.mockResolvedValue(['between-save-and-proof.txt']);
    await f.deliver();
    expect(f.outsideFinish).toHaveBeenCalledOnce();
    expect(f.attempt.outsideChanges).toEqual(['between-save-and-proof.txt']);
    expect(f.attempt.outsideChangesUnknown).toBe(false);
  });
});
