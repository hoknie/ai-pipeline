import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  refreshSpecialists,
  specialistsOf,
} from '../../../src/feature/agents/types/permissions.ts';
import { createRun } from '../../../src/feature/runs/types/index.ts';
import { requestSchema } from '../../../src/presentation/ipc/contract/index.ts';
import { openStorage } from '../storage.ts';
import { input } from './unit-plan.helpers.ts';

const limits = { v: 1, maxPerUnit: 0, maxPerStep: 2, returnPolicy: 'after_repair' } as const;

it('preserves the ordered definitions, ceiling and zero quota across refresh and database reopen', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aip-unit-escalation-'));
  const path = join(directory, 'state.db');
  let store = openStorage(path);
  try {
    const params = input({
      unitEscalation: { ...limits, candidates: ['strong', 'qa'] },
      progressObservations: { v: 1 },
      implementationProgress: { v: 1, mode: 'enforce' },
    });
    params.config.specialists.find((s) => s.slug === 'qa')!.runtimeChain = 'repair-chain';
    params.config.chains.push({
      slug: 'repair-chain',
      name: 'Repair',
      mode: 'by_provider',
      enabled: true,
      level: 'project',
      runtimes: [{ runtime: 'opencode', model: 'zai/approved', provider: 'zai', enabled: true }],
    });
    const state = createRun(params);
    const expected = structuredClone(state.run.unitEscalation!);
    expect(expected).toMatchObject({
      ...limits,
      stepId: 'code',
      ceiling: { slug: 'coder' },
      candidates: [{ slug: 'strong', model: 'openai/strong' }, { slug: 'qa' }],
      chains: [{ slug: 'repair-chain', runtimes: [{ model: 'zai/approved' }] }],
    });
    store.runs.saveRun(state);
    const config = structuredClone(state.run.config);
    config.specialists.find((s) => s.slug === 'strong')!.model = 'zai/new-model';
    config.specialists.find((s) => s.slug === 'coder')!.permissions = 'full';
    config.chains.find((c) => c.slug === 'repair-chain')!.runtimes[0]!.model = 'zai/new-model';
    refreshSpecialists(state.run.config, specialistsOf(config));
    expect(state.run.unitEscalation).toEqual(expected);
    state.run.unitEscalation!.maxPerUnit = 12;
    store.runs.saveRun(state);
    store.database.close();
    store = openStorage(path);
    const loaded = store.runs.loadRun(state.run.id)!.run;
    expect(loaded.config.specialists.find((s) => s.slug === 'strong')!.model).toBe('zai/new-model');
    expect(loaded.unitEscalation).toEqual(expected);
  } finally {
    store.database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('rejects invalid escalation authority at IPC creation and ignores it on retry', () => {
  for (const method of ['run', 'queue_add']) {
    for (const invalid of [
      null,
      limits,
      { ...limits, candidates: [] },
      { ...limits, candidates: ['strong'], useReviewSpecialist: true },
      { ...limits, candidates: ['strong'], v: 2 },
      { ...limits, candidates: ['strong'], returnPolicy: 'never' },
      { ...limits, candidates: ['strong'], maxPerUnit: -1 },
      { ...limits, candidates: ['strong'], maxPerStep: Infinity },
      { ...limits, candidates: ['strong'], maxPerUnit: 1.5 },
    ]) {
      expect(
        requestSchema.safeParse({
          method,
          params: { repository: '/repo', pipeline: 'feature', task: 'T', unitEscalation: invalid },
        }).success,
      ).toBe(false);
    }
  }
  const retry = requestSchema.parse({
    method: 'retry',
    params: {
      runId: 'r',
      group: 'g',
      refreshConfig: true,
      unitEscalation: { ...limits, useReviewSpecialist: true },
    },
  });
  expect(retry.params).not.toHaveProperty('unitEscalation');
});
