import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { MIGRATIONS } from '../../../src/platform/sqlite/migrations.ts';
import { openStorage, dropUnitPlanColumns } from '../../feature/storage.ts';
import { run, step } from '../../feature/runs/helpers.ts';
import { addItem, emptyQueue } from '../../../src/feature/queue/types/index.ts';

it('migrates an active pre-continuation run and queued task without inferring a policy', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aip-continuation-migration-'));
  const path = join(directory, 'state.db');
  let store = openStorage(path);
  try {
    const state = run(1);
    step(state);
    state.run.continuationEnvelope = { version: 1 };
    state.run.config.pipelines[0]!.continuationEnvelope = { version: 1 };
    store.runs.saveRun(state);
    const queue = emptyQueue(state.run.repository, 1000);
    addItem(queue, { pipeline: 'feature', task: 'Queued legacy input' }, 'queued1', 1000);
    store.queues.saveQueue(queue);
    dropUnitPlanColumns(store.database.connection);
    store.database.exec('ALTER TABLE runs DROP COLUMN implementation_continuation_json');
    store.database.exec('ALTER TABLE queue_items DROP COLUMN implementation_continuation_json');
    const migration = MIGRATIONS.findIndex((sql) =>
      sql.includes('ADD COLUMN implementation_continuation_json'),
    );
    expect(migration).toBeGreaterThan(0);
    store.database.exec(`PRAGMA user_version = ${migration}`);
    store.database.close();
    store = openStorage(path);
    const loaded = store.runs.loadRun(state.run.id)!;
    expect(loaded.run.implementationContinuation).toBeNull();
    expect(loaded.run.continuationEnvelope).toEqual({ version: 1 });
    expect(loaded.groups).toEqual(state.groups);
    expect(
      store.queues.loadQueue(state.run.repository)!.items[0]!.implementationContinuation,
    ).toBeUndefined();
    store.runs.saveRun(loaded);
    store.database.close();
    store = openStorage(path);
    expect(store.runs.loadRun(state.run.id)!.run.implementationContinuation).toBeNull();
  } finally {
    store.database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
