import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, SCHEMA_VERSION, migrate } from '../../../src/platform/sqlite/index.ts';

describe('attempt compatibility options migration', () => {
  it('adds nullable variant and reasoning effort to the immediately preceding schema', () => {
    const old = new DatabaseSync(':memory:');
    try {
      MIGRATIONS.slice(0, -1).forEach((sql) => old.exec(sql));
      old.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`);
      const columns = () => old.prepare('PRAGMA table_info(attempts)').all();
      expect(columns()).not.toContainEqual(expect.objectContaining({ name: 'variant' }));
      migrate(old);
      expect(columns()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'variant', type: 'TEXT', notnull: 0, dflt_value: null }),
          expect.objectContaining({
            name: 'reasoning_effort',
            type: 'TEXT',
            notnull: 0,
            dflt_value: null,
          }),
        ]),
      );
      const schema = columns();
      migrate(old);
      expect(columns()).toEqual(schema);
    } finally {
      old.close();
    }
  });
});
