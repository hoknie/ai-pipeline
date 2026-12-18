import { expect, it } from 'vitest';
import { allRuns, queueOf, start } from './queue-harness.ts';
import { input, planConfig } from '../feature/runs/unit-plan.helpers.ts';

it('refuses invalid grants before enqueue and carries the review grant through queue reload', async () => {
  const h = await start(planConfig);
  const limits = { v: 1, maxPerUnit: 1, maxPerStep: 2, returnPolicy: 'after_repair' } as const;
  const base = {
    repository: h.repo,
    pipeline: 'feature',
    task: 'Create snapshot',
    implementationProgress: { v: 1, mode: 'enforce' },
    progressObservations: { v: 1 },
    singleUnit: {
      v: 1,
      stepId: 'code',
      unitId: 'one',
      inputRev: 'i1',
      unitRevision: 'u1',
      planRevision: 'p1',
      budgetMs: 5000,
    },
    implementationContinuation: input().implementationContinuation!,
    unitEscalation: { ...limits, useReviewSpecialist: true },
  } as const;
  for (const method of ['run', 'queue_add'] as const) {
    for (const params of [
      { ...base, implementationProgress: { v: 1, mode: 'observe' } as const },
      { ...base, unitEscalation: { ...limits, candidates: ['missing'] } },
      { ...base, unitEscalation: { ...limits, candidates: ['strong', 'strong'] } },
      { ...base, unitEscalation: { ...limits, candidates: ['strong'], useReviewSpecialist: true } },
    ])
      await expect(h.call(method, params)).rejects.toThrow();
    const unsupported = {
      ...base,
      unitEscalation: { ...limits, v: 2 as const, candidates: ['strong'] },
    };
    // @ts-expect-error Deliberately send an unsupported wire version to the daemon.
    await expect(h.call(method, unsupported)).rejects.toThrow();
    expect((await queueOf(h)).items).toHaveLength(0);
    expect(await allRuns(h)).toHaveLength(0);
  }
  await h.call('queue_add', base);
  await h.restart();
  h.script({ plan: [{ waitFor: h.gate('hold') }] });
  try {
    await h.call('queue_start', { repository: h.repo });
    const [run] = await allRuns(h);
    expect(
      h.running.application.services.runs.states.get(run!.id).run.unitEscalation,
    ).toMatchObject({
      ...limits,
      candidates: [{ slug: 'strong', model: 'openai/strong' }],
      ceiling: { slug: 'coder' },
      stepId: 'code',
    });
  } finally {
    h.open('hold');
  }
});
