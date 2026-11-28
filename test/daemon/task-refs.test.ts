import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it, vi } from 'vitest';

import type { TaskRefsView } from '../../src/presentation/ipc/contract/index.ts';
import { RunRepository } from '../../src/feature/runs/repositories/index.ts';
import { startWebServer } from '../../src/presentation/web/index.ts';
import { copyTemplateRepo } from '../fixtures/template-repo.ts';
import { CODE_ONLY_CONFIG } from './harness.ts';
import { add, allRuns, start, waitQueue } from './queue-harness.ts';

describe('reading task references', () => {
  it('serves partial matches over HTTP without a selected repository and bounds both transports', async () => {
    const h = await start();
    await h.call('repository_add', { path: h.repo, slug: 'aip' });
    const first = await add(h, 'First');
    const web = await startWebServer({ socket: h.socket, port: 0 });
    try {
      const post = (keys: unknown) =>
        fetch(`http://127.0.0.1:${web.port}/api/tasks/refs`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-aip-token': web.token ?? '' },
          body: JSON.stringify({ keys }),
        });
      const response = await post(['AIP-1', 'AIP-999', 'UNKNOWN-1']);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        refs: [{ key: 'AIP-1', repository: h.repo, id: first.item, ref: 'item', title: 'First' }],
      });
      expect((await post(Array(101).fill('AIP-1'))).status).toBe(400);
      expect((await post([1])).status).toBe(400);
      await expect(h.call('task_refs', { keys: Array(101).fill('AIP-1') })).rejects.toThrow();
      expect(await h.call('task_refs', { keys: Array(100).fill('AIP-1') })).toMatchObject({
        refs: [{ id: first.item }],
      });
    } finally {
      await web.close();
    }
  });

  it('resolves local numbers and hyphenated slugs without writing repositories or links', async () => {
    const h = await start();
    await h.call('repository_add', { path: h.repo, slug: 'aip' });
    const shop = join(dirname(h.repo), 'shop');
    copyTemplateRepo(shop, CODE_ONLY_CONFIG);
    await h.call('repository_add', { path: shop, slug: 'shop-api' });
    const first = await add(h, 'First');
    const second = await add(h, 'Other project', { repository: shop });
    const before = await h.call('repositories', {});
    const db = new DatabaseSync(join(h.state, 'aip.db'), { readOnly: true });
    try {
      const links = db.prepare('SELECT * FROM task_links').all();
      const answer = (await h.call('task_refs', {
        keys: [
          'AIP-1',
          'SHOP-API-1',
          'MISSING-1',
          'AIP-999',
          'AIP-1',
          'aip-1',
          'AIP-0',
          'AIP-01',
          'AIP-9007199254740992',
          '/AIP-1',
          'https://aip-1',
        ],
      })) as TaskRefsView;
      expect(answer).toEqual({
        refs: [
          { key: 'AIP-1', repository: h.repo, id: first.item, ref: 'item', title: 'First' },
          {
            key: 'SHOP-API-1',
            repository: shop,
            id: second.item,
            ref: 'item',
            title: 'Other project',
          },
        ],
      });
      expect(await h.call('repositories', {})).toEqual(before);
      expect(db.prepare('SELECT * FROM task_links').all()).toEqual(links);
    } finally {
      db.close();
    }
    await h.call('repository_update', { path: shop, slug: 'shop-renamed' });
    expect(await h.call('task_refs', { keys: ['SHOP-API-1', 'SHOP-RENAMED-1'] })).toEqual({
      refs: [
        {
          key: 'SHOP-RENAMED-1',
          repository: shop,
          id: second.item,
          ref: 'item',
          title: 'Other project',
        },
      ],
    });
  });

  it('resolves the same key to the run after the waiting item starts', async () => {
    const h = await start();
    await h.call('repository_add', { path: h.repo, slug: 'aip' });
    const first = await add(h, 'First');
    expect(await h.call('task_refs', { keys: ['AIP-1'] })).toMatchObject({
      refs: [{ id: first.item, ref: 'item' }],
    });
    h.script({ code: [{}] });
    await h.call('queue_start', { repository: h.repo });
    await waitQueue(h, (queue) => queue.items.length === 0);
    const run = (await allRuns(h))[0]!;
    expect(await h.call('task_refs', { keys: ['AIP-1'] })).toEqual({
      refs: [{ key: 'AIP-1', repository: h.repo, id: run.id, ref: 'run', title: 'First' }],
    });
  });

  it('keeps readable pending references available when their project is disabled', async () => {
    const h = await start();
    await h.call('repository_add', { path: h.repo, slug: 'aip' });
    const first = await add(h, 'Disabled project task');
    await h.call('repository_update', { path: h.repo, enabled: false });
    expect(await h.call('task_refs', { keys: ['AIP-1'] })).toEqual({
      refs: [
        {
          key: 'AIP-1',
          repository: h.repo,
          id: first.item,
          ref: 'item',
          title: 'Disabled project task',
        },
      ],
    });
  });

  it('reads historical references without hydrating or caching run states, including fallback titles', async () => {
    const h = await start();
    await h.call('repository_add', { path: h.repo, slug: 'aip' });
    const first = await add(h, 'First');
    h.script({ code: [{}] });
    await h.call('queue_run_now', { repository: h.repo, item: first.item });
    await waitQueue(h, (queue) => queue.items.length === 0);
    const run = (await allRuns(h))[0]!;
    await h.waitFor(run.id, (view) => view.finishedAt !== null);
    const { states } = h.running.application.services.runs;
    // Seed a stored-only historical run: startup otherwise warms the ten most recent runs.
    const historical = structuredClone(states.get(run.id));
    historical.run.id = `${run.id}-historical`;
    historical.run.number = 99;
    historical.run.title = null;
    states.write(historical);
    const before = states.all();
    expect(before.some((state) => state.run.id === historical.run.id)).toBe(false);
    const load = vi.spyOn(RunRepository.prototype, 'loadRun');
    const lookup = vi.spyOn(states, 'lookup');
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect(await h.call('task_refs', { keys: ['AIP-99'] })).toEqual({
          refs: [
            { key: 'AIP-99', repository: h.repo, id: historical.run.id, ref: 'run', title: 'work' },
          ],
        });
      }
      expect(load).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalledWith(historical.run.id);
      expect(states.all()).toEqual(before);
    } finally {
      load.mockRestore();
      lookup.mockRestore();
    }
  });
});
