import { expect, it } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { RunRepository } from '../../../src/feature/runs/repositories/index.ts';
import { probeInputKeys, probeKey } from '../../../src/feature/runs/types/index.ts';
import { withConfigDefaults } from '../../../src/feature/swarm-config/types/index.ts';
import { run } from './helpers.ts';

it('keeps semantic config comparison keys across SQLite hydration of the same pinned inputs', () => {
  const database = new Database(':memory:');
  try {
    const repository = new RunRepository(database);
    const state = run(1);
    state.run.config = withConfigDefaults(state.run.config);
    const { mcp, overrides, ...other } = state.run.config.opencode;
    state.run.config.opencode = { overrides, ...other, mcp };
    const before = probeInputKeys(state);
    repository.saveRun(state);
    const hydrated = repository.loadRun(state.run.id)!;
    expect(hydrated.run.config).toEqual(state.run.config);
    // Hydration reconstructs defaults in another insertion order without changing their values.
    expect(JSON.stringify(hydrated.run.config)).not.toBe(JSON.stringify(state.run.config));
    expect(probeInputKeys(hydrated)).toEqual(before);
    hydrated.run.config.pipelines[0]!.steps[0]!.additionalPrompt = 'A real candidate change';
    expect(probeInputKeys(hydrated).config).not.toBe(before.config);
    expect(probeInputKeys(hydrated).context).toBe(before.context);
  } finally {
    database.close();
  }
});

it('ignores nested object insertion order but preserves array order and semantic differences', () => {
  const first = { variant: 'baseline', config: { model: 'a', steps: [{ b: 2, a: 1 }, { c: 3 }] } };
  const reordered = {
    config: { steps: [{ a: 1, b: 2 }, { c: 3 }], model: 'a' },
    variant: 'baseline',
  };
  expect(probeKey(first)).toBe(probeKey(reordered));
  expect(probeKey(first)).not.toBe(probeKey({ ...first, variant: 'candidate' }));
  expect(probeKey(first)).not.toBe(probeKey({ ...first, config: { ...first.config, model: 'b' } }));
  expect(probeKey(first)).not.toBe(
    probeKey({
      ...first,
      config: { ...first.config, steps: [...first.config.steps].reverse() },
    }),
  );
});
