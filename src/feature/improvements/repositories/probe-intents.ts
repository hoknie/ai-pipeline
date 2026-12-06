import type { Database } from '../../../platform/sqlite/index.ts';
import type { ProbeIntent, ProbeIntentStatus } from '../types/index.ts';

const PENDING: readonly ProbeIntentStatus[] = ['planned', 'admitted', 'running'];

/** Storage of automatic probe intentions; publication joins the state service's transaction. */
export class ProbeIntentsRepository {
  private readonly database: Database;
  constructor(database: Database) {
    this.database = database;
  }

  /** Every intention an automation pass may still have to act on, oldest id first. */
  pending(): ProbeIntent[] {
    return this.byStatus(PENDING);
  }

  /** Retired plans may still receive measurements from members completing after cancellation. */
  observable(): ProbeIntent[] {
    return this.byStatus(['done', 'cancelled']).filter((record) => record.plan != null);
  }

  /** Intentions of one improvement, whatever their status. */
  byImprovement(improvementId: string): ProbeIntent[] {
    const rows = this.database
      .prepare('SELECT record_json FROM improvement_probe_intents WHERE improvement_id = ?')
      .all(improvementId) as { record_json: string }[];
    return rows.map((row) => JSON.parse(row.record_json) as ProbeIntent);
  }

  get(id: string): ProbeIntent | undefined {
    const row = this.database
      .prepare('SELECT record_json FROM improvement_probe_intents WHERE id = ?')
      .get(id) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as ProbeIntent) : undefined;
  }

  byExperiment(experimentId: string): ProbeIntent | undefined {
    const row = this.database
      .prepare(
        `SELECT record_json FROM improvement_probe_intents
        WHERE json_extract(record_json, '$.experimentId') = ? LIMIT 1`,
      )
      .get(experimentId) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as ProbeIntent) : undefined;
  }

  /** Writes the intention once; an exact retry keeps the stored one and never overwrites it. */
  claim(record: ProbeIntent): ProbeIntent {
    this.database
      .prepare('INSERT OR IGNORE INTO improvement_probe_intents VALUES (?, ?, ?, ?)')
      .run(record.id, record.improvementId, record.candidateId, JSON.stringify(record));
    return this.get(record.id)!;
  }

  write(record: ProbeIntent): void {
    this.database
      .prepare('UPDATE improvement_probe_intents SET record_json = ? WHERE id = ?')
      .run(JSON.stringify(record), record.id);
  }

  private byStatus(status: readonly ProbeIntentStatus[]): ProbeIntent[] {
    const rows = this.database
      .prepare(
        `SELECT record_json FROM improvement_probe_intents
       WHERE json_extract(record_json, '$.status') IN (${status.map(() => '?').join(', ')})
       ORDER BY id`,
      )
      .all(...status) as { record_json: string }[];
    return rows.map((row) => JSON.parse(row.record_json) as ProbeIntent);
  }
}
