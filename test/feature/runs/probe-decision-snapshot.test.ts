import { expect, it, vi } from 'vitest';
import {
  RunProbes,
  type RunProbesDependencies,
} from '../../../src/feature/runs/services/probes/service.ts';
import type { ProbeExperiment } from '../../../src/feature/runs/types/index.ts';
import { group, run } from './helpers.ts';
import { decisionsFixture } from '../improvements/decisions-fixture.ts';

it('refuses accept without a receipt or overlay when the owner halts during asynchronous evidence checks', async () => {
  const f = decisionsFixture();
  try {
    const input = await f.input();
    const state = run(1);
    group(state).status = 'merged';
    group(state).mergeCommit = 'merge';
    let stored = {
      id: 'experiment',
      repository: '/project',
      pipeline: 'build',
      sourceRun: 'root',
      sourceGroup: 'g',
      task: 'task',
      baseCommit: 'base',
      candidates: ['baseline', 'candidate'],
      repetitions: 6,
      planned: 12,
      stopped: null,
      waiting: null,
      proposalPath: null,
      budget: { maxRuns: 12, maxTokens: null },
      runs: [{ runId: state.run.id, candidate: 'baseline', repetition: 1 }],
    } as ProbeExperiment;
    let owner: RunProbes;
    const check = vi.fn(async () => {
      await owner.halt(stored.id, 'cancelled during check');
      return { applied: true, conflicts: [] };
    });
    owner = new RunProbes({
      states: { lookup: () => state },
      store: {
        load: () => structuredClone(stored),
        save: (value: ProbeExperiment) => {
          stored = structuredClone(value);
        },
      },
      check,
      queue: { serial: async <T>(work: () => Promise<T>) => work() },
      admissions: {},
      stats: { capture: async () => {}, read: () => ({ attempts: [], wallMs: null }) },
    } as unknown as RunProbesDependencies);
    f.comparison.mockImplementation(async () => {
      await owner.decisionSnapshot(stored.id);
      throw new Error('A cancelled snapshot must not be admitted');
    });
    await expect(f.decisions.decide(input, f.context)).rejects.toThrow(
      'changed during verification',
    );
    expect(check).toHaveBeenCalledOnce();
    expect(stored.stopped).toBe('cancelled');
    expect(await f.decisions.history(input, f.context)).toEqual([]);
    expect(f.decisions.active('/project')).toEqual([]);
    expect(f.verify).not.toHaveBeenCalled();
  } finally {
    f.database.close();
  }
});
