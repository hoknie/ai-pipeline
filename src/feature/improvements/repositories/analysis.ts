import type { Database } from '../../../platform/sqlite/index.ts';
import type { AnalysisRecord } from '../types/analysis.ts';

/** Durable at-most-once dispatch journal, separate from state-transition intents. */
export class AnalysisRepository {
  private readonly database: Database;

  constructor(database: Database) {
    this.database = database;
  }

  get(id: string): AnalysisRecord | null {
    const row = this.database
      .prepare('SELECT result_json FROM improvement_analysis_dispatches WHERE id = ?')
      .get(id) as { result_json: string } | undefined;
    return row ? (JSON.parse(row.result_json) as AnalysisRecord) : null;
  }

  pending(): AnalysisRecord[] {
    const rows = this.database
      .prepare(
        "SELECT result_json FROM improvement_analysis_dispatches WHERE status IN ('prepared', 'running', 'unknown') ORDER BY id",
      )
      .all() as { result_json: string }[];
    return rows.map((row) => JSON.parse(row.result_json) as AnalysisRecord);
  }

  claim(record: AnalysisRecord): boolean {
    return (
      this.database
        .prepare(
          'INSERT OR IGNORE INTO improvement_analysis_dispatches (id, fingerprint, status, result_json) VALUES (?, ?, ?, ?)',
        )
        .run(record.id, record.fingerprint, record.status, JSON.stringify(record)).changes === 1
    );
  }

  retry(record: AnalysisRecord, previous: AnalysisRecord, unsent: boolean): boolean {
    return this.database.transaction(() => {
      if (!this.compareAndSet(record, previous)) return false;
      // Only a proven-unsent, zero-settled reservation can be admitted anew.
      if (unsent)
        this.database
          .prepare(
            `DELETE FROM improvement_agent_budgets WHERE id = ? AND stage = 'analysis'
             AND attempt = 1 AND finished_at IS NOT NULL AND measured = 0 AND measured_tokens = 0`,
          )
          .run(record.id);
      return true;
    });
  }

  compareAndSet(record: AnalysisRecord, previous: AnalysisRecord): boolean {
    return (
      this.database
        .prepare(
          'UPDATE improvement_analysis_dispatches SET status = ?, result_json = ?, fingerprint = ? WHERE id = ? AND fingerprint = ? AND status = ? AND result_json = ?',
        )
        .run(
          record.status,
          JSON.stringify(record),
          record.fingerprint,
          record.id,
          previous.fingerprint,
          previous.status,
          JSON.stringify(previous),
        ).changes === 1
    );
  }
}
