import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import { Database, SCHEMA_VERSION } from '../../src/platform/sqlite/index.ts';
import { copyDatabaseFixture } from './database.ts';

const directories: string[] = [];
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

it('copies a checkpointed schema into independent databases that survive reopening', () => {
  const root = mkdtempSync(join(tmpdir(), 'aip-database-copy-'));
  directories.push(root);
  const first = join(root, 'first.db');
  const second = join(root, 'second.db');
  copyDatabaseFixture(first);
  const database = new Database(first);
  try {
    expect(database.prepare('PRAGMA user_version').get()).toMatchObject({
      user_version: SCHEMA_VERSION,
    });
    database.prepare('INSERT INTO repositories(path, added_at) VALUES (?, ?)').run('/first', 1);
  } finally {
    database.close();
  }
  copyDatabaseFixture(second);
  const reopened = new Database(first);
  const independent = new Database(second);
  try {
    expect(reopened.prepare('SELECT path FROM repositories').all()).toEqual([{ path: '/first' }]);
    expect(independent.prepare('SELECT path FROM repositories').all()).toEqual([]);
    expect(independent.prepare('PRAGMA foreign_keys').get()).toMatchObject({ foreign_keys: 1 });
  } finally {
    reopened.close();
    independent.close();
  }
});
