import type { Database, Row } from '../../../platform/sqlite/index.ts';
import type { RunState } from '../types/index.ts';

import { hydrateRun } from './rows.ts';
import type { RunRepository } from './runs.ts';

const RECENT_FINISHED = 10;

export class FinishedRunRepository {
  private readonly database: Database;
  private readonly runs: RunRepository;

  constructor(database: Database, runs: RunRepository) {
    this.database = database;
    this.runs = runs;
  }

  finishedRuns(): RunState[] {
    const rows = this.database
      .prepare(
        'SELECT * FROM runs WHERE finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC',
      )
      .all() as Row[];
    return rows.map((row) => hydrateRun(this.database, row));
  }

  /** Every run, including historical rows that have never been loaded into memory. */
  persistedIds(): string[] {
    return (this.database.prepare('SELECT id FROM runs ORDER BY id').all() as { id: string }[]).map(
      (row) => row.id,
    );
  }

  /** Root log refs include running intents, not only terminal completions. */
  persistedLogRefs(): string[] {
    return (
      this.database
        .prepare(
          `SELECT json_extract(receipt_json, '$.logRef') AS logRef
      FROM verification_receipts WHERE json_type(receipt_json, '$.logRef') = 'text'`,
        )
        .all() as { logRef: string }[]
    ).map((row) => row.logRef);
  }

  recentRuns(limit = RECENT_FINISHED): RunState[] {
    const finished = this.database
      .prepare(
        'SELECT * FROM runs WHERE finished_at IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT ?',
      )
      .all(limit) as Row[];
    return [...this.runs.activeRuns(), ...finished.map((row) => hydrateRun(this.database, row))];
  }

  /**
   * A page of finished runs, newest created first, strictly after the cursor `before`;
   * `more` tells whether older finished runs remain.
   */
  finishedRunsPage(
    limit: number,
    before?: { createdAt: number; id: string },
    repository?: string,
    author?: string,
  ): { runs: RunState[]; more: boolean } {
    const conditions = ['finished_at IS NOT NULL'];
    const params: (string | number)[] = [];
    if (repository !== undefined) {
      conditions.push('repository = ?');
      params.push(repository);
    }
    if (author !== undefined) {
      conditions.push('author_id = ?');
      params.push(author);
    }
    if (before) {
      conditions.push('(created_at < ? OR (created_at = ? AND id < ?))');
      params.push(before.createdAt, before.createdAt, before.id);
    }
    const rows = this.database
      .prepare(
        `SELECT * FROM runs WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(...params, limit + 1) as Row[];
    return {
      runs: rows.slice(0, limit).map((row) => hydrateRun(this.database, row)),
      more: rows.length > limit,
    };
  }
}
