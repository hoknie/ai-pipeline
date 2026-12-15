import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

import type { RunRequest } from '../../src/feature/runs/types/index.ts';
import { input, planConfig } from '../feature/runs/unit-plan.helpers.ts';
import { harness, settle, startRun, until, type Harness } from './harness.ts';

const config = planConfig.replace(
  'required_checks: [npm run check]',
  'required_checks: [npm run check], verification: { v: 1, revision: catalog-1, checks: [{ id: target, command: npm test, scope: target, source: fixture, revision: c1, argv: [npm, test], cwd: . }, { id: gate, command: npm run check, scope: final, source: fixture, revision: c1, argv: [npm, run, check], cwd: . }] }',
);

function refs(h: Harness): string {
  return execFileSync('git', ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/aip/'], {
    cwd: h.repo,
    encoding: 'utf8',
  });
}

function request(h: Harness) {
  return {
    repository: h.repo,
    pipeline: 'feature',
    task: 'Three independently verified implementation parts',
    unitPlan: { v: 1, stepId: 'code' },
    implementationContinuation: input().implementationContinuation,
  } satisfies RunRequest;
}

type PlanPatch = Pick<
  RunRequest,
  'unitPlan' | 'singleUnit' | 'skip' | 'implementationContinuation'
>;

const invalid: { name: string; patch: PlanPatch }[] = [
  {
    name: 'unknown version',
    patch: { unitPlan: { v: 2, stepId: 'code' } as unknown as RunRequest['unitPlan'] },
  },
  {
    name: 'dual opt-in',
    patch: {
      singleUnit: {
        v: 1,
        stepId: 'code',
        unitId: 'first',
        planRevision: 'p1',
        unitRevision: 'u1',
        inputRev: 'i1',
        budgetMs: 4000,
      },
    },
  },
  { name: 'skipped implementation', patch: { skip: ['code', 'review'] } },
  { name: 'skipped reviewer', patch: { skip: ['review'] } },
  { name: 'missing continuation', patch: { implementationContinuation: undefined } },
];

describe('unit-plan creation through real daemon IPC', () => {
  it.each(invalid)(
    'rejects $name before queue items, runs or service refs are written',
    async ({ patch }) => {
      const h = await harness(config);
      try {
        const before = await h.call('queue', { repository: h.repo });
        const beforeRefs = refs(h);
        const beforeRuns = h.running.application.services.runs.states.all().length;
        for (const method of ['run', 'queue_add'] as const) {
          await expect(h.call(method, { ...request(h), ...patch })).rejects.toThrow();
          await settle(h);
          expect(await h.call('queue', { repository: h.repo })).toEqual(before);
          expect(refs(h)).toBe(beforeRefs);
          expect(h.running.application.services.runs.states.all()).toHaveLength(beforeRuns);
        }
        // Queued input can reach creation without the IPC schema: domain validation
        // must still run before preparing refs, including for an unknown version.
        await expect(
          h.running.application.services.runs.requests.create({ ...request(h), ...patch }, [], {
            id: 'waiting-item',
            number: 1,
          }),
        ).rejects.toThrow();
        expect(refs(h)).toBe(beforeRefs);
        expect(h.running.application.services.runs.states.all()).toHaveLength(beforeRuns);
      } finally {
        await h.close();
      }
    },
    30_000,
  );

  it('retains a postponed IPC opt-in after restart and revalidates edits before changing it', async () => {
    const h = await harness(config);
    try {
      await h.call('queue_add', { ...request(h), postponed: true });
      const items = () => h.running.application.services.queue.store.of(h.repo).items;
      const expected = structuredClone(items()[0]!);
      expect(expected.unitPlan).toEqual({ v: 1, stepId: 'code' });
      expect(expected.singleUnit).toBeUndefined();
      expect(expected.implementationContinuation).toEqual(input().implementationContinuation);
      await h.restart();
      expect(items()).toEqual([expected]);
      const beforeRefs = refs(h);
      await expect(
        h.call('queue_edit', {
          repository: h.repo,
          item: expected.id,
          skip: ['review'],
        }),
      ).rejects.toThrow();
      expect(items()).toEqual([expected]);
      expect(refs(h)).toBe(beforeRefs);
      await h.call('queue_edit', { repository: h.repo, item: expected.id, skip: ['qa'] });
      expect(items()[0]!.unitPlan).toEqual(expected.unitPlan);
      expect(items()[0]!.skip).toEqual(['qa']);
    } finally {
      await h.close();
    }
  }, 30_000);

  it('starts a real gated fake planner without fabricating an implementation admission', async () => {
    const h = await harness(config);
    try {
      h.script({ plan: [{ waitFor: h.gate('planner-report'), noReport: true }] });
      const created = await startRun(h, request(h));
      const state = h.running.application.services.runs.states.get(created.runId);
      await until(
        'real fake planner initializes its session',
        () => !!state.groups[0]?.attempts.find((attempt) => attempt.stepId === 'plan')?.sessionId,
      );
      const group = state.groups[0]!;
      expect(state.run.unitPlan).toEqual({ v: 1, stepId: 'code' });
      expect(state.run.implementationContinuation).toEqual(input().implementationContinuation);
      expect(state.run.singleUnit).toBeNull();
      expect(group.singleUnit).toBeUndefined();
      expect(group.unitPlan).toBeUndefined();
      expect(group.attempts).toHaveLength(1);
      expect(group.attempts[0]!.stepId).toBe('plan');
      expect(group.attempts[0]!.input.singleUnit).toBeUndefined();
    } finally {
      await h.close();
    }
  }, 30_000);
});
