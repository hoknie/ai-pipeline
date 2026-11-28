import { describe, expect, it, vi } from 'vitest';
import { GitEffects } from '../../../src/feature/runs/services/effects/git.ts';
import type { EffectDependencies } from '../../../src/feature/runs/services/effects/context.ts';
import type { ActionRunner } from '../../../src/feature/runs/services/effects/actions.ts';
import type { OutsideChanges } from '../../../src/feature/runs/services/effects/outside.ts';
import { groupRef } from '../../../src/feature/runs/types/index.ts';
import { run } from './helpers.ts';

const fake = vi.hoisted(() => ({ head: 'base', ref: 'base', dirty: true, locked: true }));
vi.mock('../../../src/platform/git/index.ts', async (original) => ({
  ...(await original<object>()),
  git: vi.fn(async (_tree: string, ...args: string[]) => {
    if (args[0] === 'rev-list') return fake.head === fake.ref ? '0' : '1';
    if (args[0] === 'reset') {
      fake.head = fake.ref;
      fake.dirty = true;
      return '';
    }
    throw new Error(`unexpected git call ${args.join(' ')}`);
  }),
  commitAll: vi.fn(async () => {
    if (!fake.dirty) return null;
    fake.head = 'implementation';
    fake.dirty = false;
    if (fake.locked) throw new Error('cannot lock ref');
    fake.ref = fake.head;
    return fake.head;
  }),
}));

describe('step commit retry after update-ref failure', () => {
  it('repairs a clean HEAD ahead of groupRef before acknowledging the handoff', async () => {
    const state = run(1);
    const apply = vi.fn(async () => {});
    const effects = new GitEffects(
      {
        context: { apply },
        diff: { refreshDiff: vi.fn(async () => {}) },
      } as unknown as EffectDependencies,
      {} as ActionRunner,
      {} as OutsideChanges,
    );
    await effects.commit(state, 'group-1', 'code', 'implementation', 1);
    expect(fake).toMatchObject({ head: 'implementation', ref: 'base', dirty: false });
    expect(apply).toHaveBeenLastCalledWith(
      state,
      expect.objectContaining({ kind: 'commit_failed' }),
    );
    fake.locked = false;
    await effects.commit(state, 'group-1', 'code', 'retry', 2);
    expect(fake.ref).toBe('implementation');
    expect(apply).toHaveBeenLastCalledWith(state, {
      kind: 'commit_succeeded',
      group: 'group-1',
      seq: 2,
    });
    const { git, commitAll } = await import('../../../src/platform/git/index.ts');
    expect(git).toHaveBeenCalledWith(
      expect.any(String),
      'reset',
      '--soft',
      groupRef(state.run, 'group-1'),
    );
    expect(commitAll).toHaveBeenCalledTimes(2);
  });
});
