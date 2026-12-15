import { expect, it } from 'vitest';
import { allRuns, queueOf, start } from './queue-harness.ts';
import { input, planConfig } from '../feature/runs/unit-plan.helpers.ts';

it('refuses invalid active modes before enqueue and carries a valid mode from a reloaded waiting item', async () => {
  const h = await start(planConfig);
  const base = {
    repository: h.repo,
    pipeline: 'feature',
    task: 'Create snapshot',
    implementationProgress: { v: 1, mode: 'observe' },
  } as const;
  const options = {
    singleUnit: {
      v: 1 as const,
      stepId: 'code',
      unitId: 'one',
      inputRev: 'i1',
      unitRevision: 'u1',
      planRevision: 'p1',
      budgetMs: 5000,
    },
    implementationContinuation: input().implementationContinuation!,
    progressObservations: { v: 1 as const },
  };
  for (const method of ['queue_add', 'run'] as const) {
    for (const params of [
      base,
      { ...base, ...options, progressObservations: undefined },
      { ...base, ...options, implementationContinuation: undefined },
    ])
      await expect(h.call(method, params)).rejects.toThrow('implementationProgress');
    expect((await queueOf(h)).items).toHaveLength(0);
    expect(await allRuns(h)).toHaveLength(0);
  }
  await h.call('queue_add', { ...base, ...options });
  await h.restart();
  h.script({ plan: [{ waitFor: h.gate('hold') }] });
  try {
    await h.call('queue_start', { repository: h.repo });
    const [run] = await allRuns(h);
    expect(
      h.running.application.services.runs.states.get(run!.id).run.implementationProgress,
    ).toEqual(base.implementationProgress);
  } finally {
    h.open('hold');
  }
});
