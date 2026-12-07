import { copyFileSync } from 'node:fs';
import { inject } from 'vitest';

/** A fresh file-backed database, copied from the closed schema prepared in global setup. */
export function copyDatabaseFixture(destination: string): void {
  copyFileSync(inject('databaseTemplate'), destination);
}
