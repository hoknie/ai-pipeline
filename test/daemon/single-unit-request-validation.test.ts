import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

import type { SingleUnitDescriptor } from '../../src/feature/runs/types/index.ts';
import type { QueueView } from '../../src/presentation/ipc/contract/index.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';
import { harness, settle } from './harness.ts';

const descriptor: SingleUnitDescriptor = {
  v: 1,
  stepId: 'code',
  unitId: 'parser',
  planRevision: 'p7',
  unitRevision: 'u3',
  inputRev: 'i9',
  budgetMs: 10_000,
};
const withVariant = CONFIG.replace(
  '    feature:\n',
  '    feature:\n      variants:\n        no-review: { skip: [review] }\n',
);

describe('single-unit validation before queue and ref writes', () => {
  it.each([{ skip: ['review'] }, { variant: 'no-review' }, { pipeline: 'plain' }])(
    'rejects an invalid queued edit without changing the item: %j',
    async (patch) => {
      const h = await harness(
        `${withVariant}    plain:\n      steps:\n        - { id: code, specialist: coder }\n`,
      );
      try {
        const blocked = (await h.call('queue_add', {
          repository: h.repo,
          pipeline: 'feature',
          task: 'Postponed prerequisite',
          postponed: true,
        })) as QueueView;
        const added = (await h.call('run', {
          repository: h.repo,
          pipeline: 'feature',
          task: 'Keep accepted unit',
          singleUnit: descriptor,
          after: [blocked.items[0]!.id],
        })) as QueueView & { item: string };
        const stored = () =>
          h.running.application.services.queue.store
            .of(h.repo)
            .items.find((item) => item.id === added.item);
        const beforeItem = structuredClone(stored());
        const before = await h.call('queue', { repository: h.repo });
        await expect(
          h.call('queue_edit', { repository: h.repo, item: added.item, ...patch }),
        ).rejects.toThrow(/singleUnit.stepId must name a managed implementation step/);
        expect(await h.call('queue', { repository: h.repo })).toEqual(before);
        expect(stored()).toEqual(beforeItem);
        const edited = (await h.call('queue_edit', {
          repository: h.repo,
          item: added.item,
          skip: ['qa'],
        })) as QueueView;
        expect(edited.items.find((item) => item.id === added.item)).toMatchObject({ skip: ['qa'] });
        expect(stored()?.singleUnit).toEqual(descriptor);
      } finally {
        await h.close();
      }
    },
    30_000,
  );

  it.each([
    { name: 'unmanaged step', singleUnit: { ...descriptor, stepId: 'plan' } },
    { name: 'unknown step', singleUnit: { ...descriptor, stepId: 'absent' } },
    { name: 'skipped target', singleUnit: descriptor, skip: ['code', 'review'] },
    { name: 'skipped reviewer', singleUnit: descriptor, skip: ['review'] },
    { name: 'variant-skipped reviewer', singleUnit: descriptor, variant: 'no-review' },
  ])(
    'rejects $name with the actual IPC error and no item or refs',
    async (test) => {
      const h = await harness(withVariant);
      try {
        const before = await h.call('queue', { repository: h.repo });
        const refs = () =>
          execFileSync('git', ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/aip/'], {
            cwd: h.repo,
            encoding: 'utf8',
          });
        const beforeRefs = refs();
        const { name: _name, ...request } = test;
        // Unlike startRun(), this observes the daemon error rather than a helper's "queued" error.
        await expect(
          h.call('run', {
            repository: h.repo,
            pipeline: 'feature',
            task: 'Invalid single-unit target',
            ...request,
          }),
        ).rejects.toThrow(/singleUnit.stepId must name a managed implementation step/);
        await settle(h);
        expect(await h.call('queue', { repository: h.repo })).toEqual(before);
        expect(refs()).toBe(beforeRefs);
      } finally {
        await h.close();
      }
    },
    30_000,
  );

  it('revalidates the effective target at run creation before preparing refs', async () => {
    const h = await harness(withVariant);
    try {
      const refs = () =>
        execFileSync('git', ['for-each-ref', 'refs/aip/'], { cwd: h.repo, encoding: 'utf8' });
      const beforeRefs = refs();
      await expect(
        h.running.application.services.runs.requests.create(
          {
            repository: h.repo,
            pipeline: 'feature',
            task: 'Queued input whose effective pipeline changed',
            singleUnit: descriptor,
            variant: 'no-review',
          },
          [],
          { id: 'waiting-item', number: 1 },
        ),
      ).rejects.toThrow(/singleUnit.stepId must name a managed implementation step/);
      expect(refs()).toBe(beforeRefs);
    } finally {
      await h.close();
    }
  }, 30_000);
});
