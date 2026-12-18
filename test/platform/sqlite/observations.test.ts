import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { MIGRATIONS } from '../../../src/platform/sqlite/migrations.ts';
import { openStorage, dropProjectOrganization } from '../../feature/storage.ts';
import { run, step } from '../../feature/runs/helpers.ts';
import { addItem, emptyQueue } from '../../../src/feature/queue/types/index.ts';

it('migrates an active legacy run and waiting item without enabling observations', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aip-observation-migration-'));
  const path = join(directory, 'state.db');
  let storage = openStorage(path);
  try {
    const state = run(1);
    step(state);
    storage.runs.saveRun(state);
    const queue = emptyQueue(state.run.repository, 1000);
    addItem(queue, { pipeline: 'feature', task: 'Legacy queued task' }, 'queued-legacy', 1000);
    storage.queues.saveQueue(queue);
    dropProjectOrganization(storage.database.connection);
    storage.database.exec(
      'ALTER TABLE runs DROP COLUMN implementation_progress_json; ALTER TABLE queue_items DROP COLUMN implementation_progress_json;',
    );
    storage.database.exec(
      'ALTER TABLE runs DROP COLUMN progress_observations_json; ALTER TABLE queue_items DROP COLUMN progress_observations_json;',
    );
    const index = MIGRATIONS.findIndex((sql) =>
      sql.includes('ADD COLUMN progress_observations_json'),
    );
    expect(index).toBeGreaterThan(0);
    storage.database.exec(`PRAGMA user_version = ${index}`);
    storage.database.close();
    storage = openStorage(path);
    const loaded = storage.runs.loadRun(state.run.id)!;
    expect(loaded.run.progressObservations).toBeNull();
    expect(loaded.run.implementationProgress).toBeNull();
    expect(loaded.run.unitEscalation).toBeNull();
    expect(
      storage.queues.loadQueue(state.run.repository)!.items[0]!.unitEscalation,
    ).toBeUndefined();
    expect(loaded).not.toHaveProperty('snapshot');
    expect(loaded.groups).toEqual(state.groups);
    expect(
      storage.queues.loadQueue(state.run.repository)!.items[0]!.progressObservations,
    ).toBeUndefined();
    storage.runs.saveRun(loaded);
    storage.database.close();
    storage = openStorage(path);
    expect(storage.runs.loadRun(state.run.id)!.run.progressObservations).toBeNull();
  } finally {
    storage.database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
