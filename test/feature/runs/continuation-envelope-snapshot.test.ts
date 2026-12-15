import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { MIGRATIONS } from '../../../src/platform/sqlite/migrations.ts';
import { openStorage, temporaryStorage } from '../storage.ts';
import { CONFIG_TEXT, config, run, step } from './helpers.ts';
import { createRun } from '../../../src/feature/runs/types/create.ts';
import { probeInputOf, sameProbeInput } from '../../../src/feature/runs/types/probe/probe.ts';

const ENABLED = CONFIG_TEXT.replace(
  '    feature:',
  '    feature:\n      continuation_envelope: { version: 1 }',
);

describe('creation-only continuation envelope snapshot', () => {
  it.each([false, true])('probes repeat frozen policy after config refresh: %s', (enabled) => {
    const source = run(1, { configText: enabled ? ENABLED : CONFIG_TEXT });
    source.run.config = config(enabled ? CONFIG_TEXT : ENABLED);
    const probe = createRun({
      id: 'probe0000001',
      number: source.run.number,
      repository: source.run.repository,
      pipeline: source.run.pipeline,
      baseCommit: source.run.baseCommit,
      config: source.run.config,
      configIsResolved: true,
      continuationEnvelope: source.run.continuationEnvelope ?? null,
      dirtyWarning: false,
      groups: source.groups.map(({ title, task }) => ({ title, task })),
      split: false,
      now: 2000,
    });
    expect(probe.run.continuationEnvelope).toEqual(enabled ? { version: 1 } : null);
    expect(sameProbeInput(probeInputOf(source), probeInputOf(probe))).toBe(true);
    if (!enabled) {
      const olderInput = probeInputOf(source);
      delete olderInput.continuationEnvelope;
      expect(sameProbeInput(olderInput, probeInputOf(probe))).toBe(true);
    }
    probe.run.continuationEnvelope = enabled ? null : { version: 1 };
    expect(sameProbeInput(probeInputOf(source), probeInputOf(probe))).toBe(false);
  });

  it.each([false, true])('round-trips opt-in=%s independently of pipeline edits', (enabled) => {
    const store = temporaryStorage();
    try {
      const state = run(1, { configText: enabled ? ENABLED : CONFIG_TEXT });
      const frozen = enabled ? { version: 1 } : null;
      expect(state.run.continuationEnvelope).toEqual(frozen);
      expect(state.run.continuationEnvelope).not.toBe(
        state.run.config.pipelines[0]!.continuationEnvelope,
      );
      store.runs.saveRun(state);
      const loaded = store.runs.loadRun(state.run.id)!;
      expect(loaded.run.continuationEnvelope).toEqual(frozen);
      expect(loaded.run.config).toEqual(state.run.config);
      transition(
        loaded,
        {
          kind: 'variant_set',
          variant: 'default',
          config: config(enabled ? CONFIG_TEXT : ENABLED),
        },
        2000,
      );
      expect(loaded.run.continuationEnvelope).toEqual(frozen);
      store.runs.saveRun(loaded);
      expect(store.runs.loadRun(state.run.id)!.run.continuationEnvelope).toEqual(frozen);
    } finally {
      store.database.close();
    }
  });

  it('keeps the database selection immutable even if a subsequent save changes the DTO', () => {
    const store = temporaryStorage();
    try {
      const state = run(1, { configText: ENABLED });
      store.runs.saveRun(state);
      state.run.continuationEnvelope = null;
      store.runs.saveRun(state);
      expect(store.runs.loadRun(state.run.id)!.run.continuationEnvelope).toEqual({ version: 1 });
      const legacy = run(1, { id: 'legacy000001' });
      delete legacy.run.continuationEnvelope;
      store.runs.saveRun(legacy);
      legacy.run.continuationEnvelope = { version: 1 };
      store.runs.saveRun(legacy);
      expect(store.runs.loadRun(legacy.run.id)!.run.continuationEnvelope).toBeNull();
    } finally {
      store.database.close();
    }
  });

  it('migrates an active older snapshot without inferring the opt-in from its config', () => {
    const directory = mkdtempSync(join(tmpdir(), 'aip-envelope-migration-'));
    const path = join(directory, 'state.db');
    let store = openStorage(path);
    try {
      const state = run(1);
      step(state);
      state.run.config.pipelines[0]!.continuationEnvelope = { version: 1 };
      store.runs.saveRun(state);
      store.database.exec('ALTER TABLE runs DROP COLUMN implementation_continuation_json');
      store.database.exec('ALTER TABLE queue_items DROP COLUMN implementation_continuation_json');
      store.database.exec('ALTER TABLE runs DROP COLUMN continuation_envelope_json');
      store.database.exec('ALTER TABLE runs DROP COLUMN single_unit_json');
      store.database.exec('ALTER TABLE groups DROP COLUMN single_unit_json');
      store.database.exec('ALTER TABLE queue_items DROP COLUMN single_unit_json');
      store.database.exec(`PRAGMA user_version = ${MIGRATIONS.length - 3}`);
      store.database.close();
      store = openStorage(path);
      const loaded = store.runs.loadRun(state.run.id)!;
      expect(loaded.run.config).toEqual(state.run.config);
      expect(loaded.run.continuationEnvelope).toBeNull();
      expect(loaded.groups).toEqual(state.groups);
      store.runs.saveRun(loaded);
      store.database.close();
      store = openStorage(path);
      expect(store.runs.loadRun(state.run.id)!.run.continuationEnvelope).toBeNull();
    } finally {
      store.database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
