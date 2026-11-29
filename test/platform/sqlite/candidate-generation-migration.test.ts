import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { MIGRATIONS, SCHEMA_VERSION, migrate } from '../../../src/platform/sqlite/index.ts';

it('adds isolated candidate journals to the previous schema without rewriting legacy entities', () => {
  const database = new DatabaseSync(':memory:');
  try {
    for (const migration of MIGRATIONS.slice(0, 65)) database.exec(migration);
    database.exec('PRAGMA user_version = 65');
    const legacy = JSON.stringify({
      id: 'legacy',
      entities: [{ kind: 'candidate', id: 'old', diff: 'legacy diff' }],
    });
    database
      .prepare(
        `INSERT INTO improvements (id, repository, pipeline, rev, stage, state_json)
      VALUES ('legacy', '/project', 'build', 5, 'candidate', ?)`,
      )
      .run(legacy);
    migrate(database);
    expect(
      (database.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
    ).toBe(SCHEMA_VERSION);
    for (const table of [
      'improvement_generation_calls',
      'improvement_generation_intents',
      'improvement_candidate_fingerprints',
      'improvement_candidate_sources',
      'improvement_candidate_suppressions',
    ])
      expect(database.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    expect(
      database.prepare("SELECT state_json FROM improvements WHERE id = 'legacy'").get(),
    ).toEqual({ state_json: legacy });
    const schema = database.prepare('SELECT name, sql FROM sqlite_master ORDER BY name').all();
    migrate(database);
    expect(database.prepare('SELECT name, sql FROM sqlite_master ORDER BY name').all()).toEqual(
      schema,
    );
  } finally {
    database.close();
  }
});
