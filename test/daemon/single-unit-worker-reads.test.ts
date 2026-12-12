import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { GroupView } from '../../src/presentation/ipc/contract/index.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';
import { harness, startRun, until } from './harness.ts';

it('scopes new unit reads to the assigned worker group through real IPC', async () => {
  const h = await harness(CONFIG);
  try {
    const gated = { waitFor: h.gate('writers-exit'), noReport: true };
    h.script({ plan: [{}, {}], code: [gated, gated] });
    const created = await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [
        { title: 'Alpha', task: 'Alpha task' },
        { title: 'Beta', task: 'Beta task' },
      ],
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
    const runs = h.running.application.services.runs;
    const state = runs.states.get(created.runId);
    const tokens = () => {
      const path = join(h.fakeState, 'calls.jsonl');
      return existsSync(path)
        ? readFileSync(path, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as { step: string; workerToken: string })
            .filter((call) => call.step === 'code')
        : [];
    };
    await until('both assigned writers', () => tokens().length === 2);
    const token = tokens()[0]!.workerToken;
    const ownSlug = runs.effects.attemptFor(token)!.group;
    const neighbour = state.groups.find((group) => group.slug !== ownSlug)!;
    expect(state.groups.every((group) => group.singleUnit?.admissions.length === 1)).toBe(true);
    const read = (group: string) =>
      h.call('worker_run_show', {
        token,
        run: state.run.id,
        group,
      }) as Promise<{ group: GroupView }>;
    expect((await read(ownSlug)).group.singleUnit).toMatchObject({
      unitId: 'parser',
      inputRev: 'i9',
    });
    const nearby = (await read(neighbour.slug)).group;
    expect(nearby).toMatchObject({ slug: neighbour.slug, task: neighbour.task });
    expect(nearby).not.toHaveProperty('singleUnit');
    expect((await h.group(state.run.id, neighbour.slug)).singleUnit).toMatchObject({
      unitId: 'parser',
    });
    await expect(
      h.call('worker_run_show', {
        token,
        run: state.run.id,
        group: neighbour.slug,
        pageBytes: 4096,
      }),
    ).rejects.toThrow(/restricted to the worker run\/group/);
  } finally {
    await h.close();
  }
}, 30_000);
