import { describe, expect, it } from 'vitest';
import { probeCheck } from '../../../src/feature/runs/services/probes/check.ts';
import { OutsideChanges } from '../../../src/feature/runs/services/effects/outside.ts';
import { guardProbeInput } from '../../../src/feature/runs/services/effects/prepare/probe-input.ts';
import type { EffectDependencies } from '../../../src/feature/runs/services/effects/context.ts';
import { transition, type Event } from '../../../src/feature/runs/machine/index.ts';
import { temporaryStorage } from '../storage.ts';
import { group, run, step } from './helpers.ts';

describe('unusable automatic probe evidence', () => {
  it('does not score a refused input as a cleanly measured baseline failure after reload', async () => {
    const state = run(1);
    step(state);
    const work = group(state);
    const dependencies = {
      verifyProbeInput: async () => {
        throw new Error('snapshot changed');
      },
      context: {
        apply: async (_state: unknown, event: Event) => {
          transition(state, event, 2000);
        },
      },
    } as unknown as EffectDependencies;
    expect(
      await guardProbeInput(dependencies, state, {
        run: state.run.id,
        group: work.slug,
        seq: work.attempts[0]!.seq,
      }),
    ).toBe(false);
    const store = temporaryStorage();
    try {
      store.runs.saveRun(state);
      const reloaded = store.runs.loadRun(state.run.id)!;
      await expect(probeCheck(reloaded)).rejects.toThrow('input could not be reproduced');
    } finally {
      store.database.close();
    }
  });

  it.each(['off', 'warn'] as const)('keeps missing outside capture unknown (%s)', async (mode) => {
    const state = run(1);
    state.run.repository = '/nonexistent-probe-measurement';
    state.run.config.outsideChanges = mode;
    const outside = new OutsideChanges();
    const key = { run: state.run.id, group: 'group-1', seq: 1 };
    await outside.begin(state, key);
    expect(await outside.finish(state, key)).toBeNull();
  });

  it('persists the difference between unknown and measured empty outside changes', () => {
    const state = run(1);
    step(state);
    const attempt = group(state).attempts[0]!;
    const store = temporaryStorage();
    try {
      attempt.outsideChangesUnknown = true;
      store.runs.saveRun(state);
      expect(group(store.runs.loadRun(state.run.id)!).attempts[0]!.outsideChangesUnknown).toBe(
        true,
      );
      attempt.outsideChangesUnknown = false;
      store.runs.saveRun(state);
      expect(group(store.runs.loadRun(state.run.id)!).attempts[0]!.outsideChangesUnknown).toBe(
        false,
      );
    } finally {
      store.database.close();
    }
  });

  it('can restore an unspawned scheduler reservation exactly after reloading', () => {
    const state = run(1);
    const pending = structuredClone(group(state).pending);
    step(state);
    const store = temporaryStorage();
    try {
      store.runs.saveRun(state);
      const loaded = store.runs.loadRun(state.run.id)!;
      transition(loaded, { kind: 'attempt_deferred', group: 'group-1', seq: 1 }, 2000);
      expect(group(loaded).attempts).toEqual([]);
      expect(group(loaded).status).toBe('queued');
      expect(group(loaded).pending).toEqual(pending);
    } finally {
      store.database.close();
    }
  });
});
