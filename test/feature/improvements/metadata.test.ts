import { expect, it } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { createImprovementsServices } from '../../../src/feature/improvements/services/index.ts';
import { command, events, scope } from './fixtures.ts';

it('projects only scope and distinct source roots for authorization before loading snapshots', () => {
  const database = new Database(':memory:');
  try {
    const { state } = createImprovementsServices({
      database,
      now: () => 100,
      policy: { resolve: () => ({ mode: 'automatic_probes', revision: 'policy' }) },
    });
    for (const [index, event] of events().slice(0, 5).entries())
      state.record(command(index + 1, event));
    expect(state.metadata(scope)).toEqual([
      {
        id: 'one',
        repository: scope.repository,
        pipeline: scope.pipeline,
        sourceRootIds: ['root-a', 'root-b'],
        stage: 'candidate',
        kinds: ['problem', 'hypothesis', 'candidate'],
        outcomes: [],
      },
    ]);
    expect(state.metadata({ ...scope, pipeline: 'other' })).toEqual([]);
    expect(state.metadata({ ...scope, stage: 'waiting' })).toEqual([]);
    expect(state.metadata({ ...scope, reason: 'unknown' })).toEqual([]);
    expect(state.metadata({ repository: '/other' })).toEqual([]);
  } finally {
    database.close();
  }
});
