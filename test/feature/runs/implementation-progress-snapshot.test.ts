import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { addItem, emptyQueue } from '../../../src/feature/queue/types/index.ts';
import { createRun } from '../../../src/feature/runs/types/index.ts';
import { requestSchema } from '../../../src/presentation/ipc/contract/index.ts';
import { openStorage } from '../storage.ts';
import { input } from './unit-plan.helpers.ts';

it('preserves omission and each explicit mode across queue and run database reopen', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aip-progress-'));
  const path = join(directory, 'state.db');
  let store = openStorage(path);
  try {
    const queue = emptyQueue('/repo', 1000);
    const modes = [undefined, 'off', 'observe', 'enforce'] as const;
    for (const mode of modes) {
      const id = mode ?? 'legacy';
      const policy = mode && { v: 1 as const, mode };
      const params = input({ id, implementationProgress: policy, progressObservations: { v: 1 } });
      const state = createRun(params);
      if (policy) expect(state.run.implementationProgress).not.toBe(policy);
      store.runs.saveRun(state);
      // Updating an existing row (e.g. refresh-config) cannot rewrite its creation policy.
      state.run.implementationProgress = { v: 1, mode: 'enforce' };
      store.runs.saveRun(state);
      addItem(queue, { ...params, task: id, groups: undefined }, id, 1000);
    }
    store.queues.saveQueue(queue);
    store.database.close();
    store = openStorage(path);
    const items = store.queues.loadQueue('/repo')!.items;
    for (const [index, mode] of modes.entries()) {
      const policy = mode && { v: 1, mode };
      expect(items[index]!.implementationProgress).toEqual(policy);
      expect(store.runs.loadRun(mode ?? 'legacy')!.run.implementationProgress).toEqual(
        policy ?? null,
      );
    }
    for (const table of ['runs', 'queue_items'])
      store.database.exec(
        `UPDATE ${table} SET implementation_progress_json = '{"v":2,"mode":"enforce"}' WHERE id = 'observe'`,
      );
    expect(() => store.runs.loadRun('observe')).toThrow('implementationProgress.v');
    expect(() => store.queues.loadQueue('/repo')).toThrow('implementationProgress.v');
  } finally {
    store.database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('rejects ambiguous ownership and requires finite continuation limits for active modes', () => {
  const params = input({
    implementationProgress: { v: 1, mode: 'enforce' },
    progressObservations: { v: 1 },
  });
  const steps = params.config.pipelines[0]!.steps;
  steps.push({ ...structuredClone(steps.find((s) => s.id === 'review')!), id: 'review2' });
  expect(() => createRun(params)).toThrow('exactly one managed review cycle');
  steps.pop();
  params.implementationContinuation!.stepTokens = Infinity;
  expect(() => createRun(params)).toThrow('implementationContinuation.stepTokens');
  expect(
    createRun(
      input({
        implementationProgress: { v: 1, mode: 'off' },
        unitPlan: undefined,
        implementationContinuation: undefined,
      }),
    ).run.implementationProgress,
  ).toEqual({ v: 1, mode: 'off' });
});

it('rejects invalid policy fields at IPC and cannot opt in through refresh', () => {
  for (const implementationProgress of [
    null,
    { v: 2, mode: 'off' },
    { v: 1, mode: 'auto' },
    { v: 1 },
    { v: 1, mode: 'observe', extra: 1 },
  ]) {
    for (const method of ['run', 'queue_add'])
      expect(
        requestSchema.safeParse({
          method,
          params: { repository: '/repo', pipeline: 'feature', task: 'T', implementationProgress },
        }).success,
      ).toBe(false);
  }
  const refresh = requestSchema.parse({
    method: 'retry',
    params: {
      runId: 'r',
      group: 'g',
      refreshConfig: true,
      implementationProgress: { v: 1, mode: 'enforce' },
    },
  });
  expect(refresh.params).not.toHaveProperty('implementationProgress');
});
