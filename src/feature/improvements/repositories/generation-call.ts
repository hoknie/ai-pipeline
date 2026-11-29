import type { Database } from '../../../platform/sqlite/index.ts';
import type { GenerationCallRecord } from '../types/generation-call.ts';

/** Durable at-most-once dispatch journal, independent of candidate publication. */
export class GenerationCallRepository {
  private readonly database: Database;

  constructor(database: Database) {
    this.database = database;
  }

  get(id: string): GenerationCallRecord | null {
    const row = this.database
      .prepare('SELECT result_json FROM improvement_generation_calls WHERE id = ?')
      .get(id) as { result_json: string } | undefined;
    return row ? (JSON.parse(row.result_json) as GenerationCallRecord) : null;
  }

  pending(): GenerationCallRecord[] {
    const rows = this.database
      .prepare(
        "SELECT result_json FROM improvement_generation_calls WHERE status IN ('prepared', 'running', 'unknown') ORDER BY id",
      )
      .all() as { result_json: string }[];
    return rows.map((row) => JSON.parse(row.result_json) as GenerationCallRecord);
  }

  claim(record: GenerationCallRecord): boolean {
    return (
      this.database
        .prepare(
          'INSERT OR IGNORE INTO improvement_generation_calls (id, fingerprint, status, result_json) VALUES (?, ?, ?, ?)',
        )
        .run(record.id, record.fingerprint, record.status, JSON.stringify(record)).changes === 1
    );
  }

  retry(record: GenerationCallRecord, previous: GenerationCallRecord, unsent: boolean): boolean {
    return this.database.transaction(() => {
      if (!this.compareAndSet(record, previous)) return false;
      if (unsent)
        this.database
          .prepare(
            `DELETE FROM improvement_agent_budgets WHERE id = ? AND stage = 'generation'
        AND attempt = 1 AND finished_at IS NOT NULL AND measured = 0 AND measured_tokens = 0`,
          )
          .run(record.id);
      return true;
    });
  }

  compareAndSet(record: GenerationCallRecord, previous: GenerationCallRecord): boolean {
    return (
      this.database
        .prepare(
          'UPDATE improvement_generation_calls SET status = ?, result_json = ?, fingerprint = ? WHERE id = ? AND fingerprint = ? AND status = ? AND result_json = ?',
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
