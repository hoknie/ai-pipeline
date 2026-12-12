import { expect, it, vi } from 'vitest';
import { createRun, singleUnitScope } from '../../../src/feature/runs/types/index.ts';
import { dispatch, transition } from '../../../src/feature/runs/machine/index.ts';
import { startWithRegistrySkills } from '../../../src/feature/runs/services/effects/skills/outside-queue.ts';
import type { EffectDependencies } from '../../../src/feature/runs/services/effects/context.ts';
import { config, finish } from './helpers.ts';
import { CONFIG } from './review/helpers.ts';

function fixture() {
  const state = createRun({
    id: 'prepare00001',
    number: 1,
    repository: '/repo',
    pipeline: 'feature',
    config: config(CONFIG),
    baseCommit: 'abc',
    dirtyWarning: false,
    now: 1000,
    split: false,
    groups: [{ title: 'Group', task: 'code' }],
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
  const scope = singleUnitScope(state, group, attempt)!;
  const context = {
    stopping: false,
    serial: async <T>(work: () => Promise<T>) => work(),
    apply: async (_state: typeof state, event: Parameters<typeof transition>[1]) => {
      transition(state, event, 1100);
    },
  } as EffectDependencies['context'];
  const begin = vi.fn(async () => {
    transition(state, { kind: 'unit_spawn_claimed', scope }, 1100);
  });
  const fail = vi.fn(async () => {
    throw new Error('stale failure must never reach attempt_exited');
  });
  const key = { run: state.run.id, group: group.slug, seq: attempt.seq };
  return { state, group, context, begin, fail, key };
}

it('gives only one preparation publication ownership before pinning or claiming the writer', async () => {
  const { state, group, context, begin, fail, key } = fixture();
  const first = Promise.withResolvers<{ pinned: []; problems: [] }>();
  const pin = vi.fn().mockReturnValueOnce(first.promise);
  const deps = { context, registrySkills: { pin, materialize: vi.fn() } };
  const plan = { kind: 'registry' as const, wanted: [], missing: ['registry:test'] };
  const a = startWithRegistrySkills(deps, state, key, plan, '/unused', begin, fail);
  const b = startWithRegistrySkills(deps, state, key, plan, '/unused', begin, fail);
  first.resolve({ pinned: [], problems: [] });
  await a;
  await b;
  expect(pin).toHaveBeenCalledTimes(1);
  expect(begin).toHaveBeenCalledTimes(1);
  expect(fail).not.toHaveBeenCalled();
  expect(group.singleUnit!.admissions[0]).toMatchObject({
    spawned: true,
    exited: false,
    revoked: false,
  });
});

it('does not let a delayed materialization overwrite skills after a writer begins', async () => {
  const { state, context, begin, fail, key } = fixture();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<string[]>();
  const pin = vi.fn(async () => ({
    pinned: [{ name: 'test', version: 'v1', connection: 'main' }],
    problems: [],
  }));
  const materialize = vi.fn(async () => {
    entered.resolve();
    return release.promise;
  });
  const deps = { context, registrySkills: { pin, materialize } };
  const plan = {
    kind: 'registry' as const,
    wanted: [{ name: 'test', text: 'registry:test' }],
    missing: ['registry:test'],
  };
  const first = startWithRegistrySkills(deps, state, key, plan, '/unused', begin, fail);
  await entered.promise;
  // The first publisher has not claimed spawn yet; admission checks alone still pass.
  await startWithRegistrySkills(deps, state, key, plan, '/unused', begin, fail);
  expect(materialize).toHaveBeenCalledTimes(1);
  expect(begin).not.toHaveBeenCalled();
  release.resolve([]);
  await first;
  // Replayed preparation after spawn must not even lay files out in the active folder.
  await startWithRegistrySkills(deps, state, key, plan, '/unused', begin, fail);
  expect(materialize).toHaveBeenCalledTimes(1);
  expect(begin).toHaveBeenCalledTimes(1);
  expect(fail).not.toHaveBeenCalled();
});
