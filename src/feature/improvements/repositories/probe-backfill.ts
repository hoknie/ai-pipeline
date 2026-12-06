import type { Database } from '../../../platform/sqlite/index.ts';
import type { Candidate, ImprovementState } from '../types/index.ts';

/** Published candidates not yet represented in the durable automatic probe inbox. */
export class ProbeBackfillRepository {
  private readonly database: Database;

  constructor(database: Database) {
    this.database = database;
  }

  missing(): { state: ImprovementState; candidate: Candidate }[] {
    const rows = this.database
      .prepare(
        `SELECT i.state_json, c.entity_json FROM improvement_candidates c
         JOIN improvements i ON i.id = c.improvement_id
         LEFT JOIN improvement_probe_intents p ON p.candidate_id = c.id
         WHERE p.id IS NULL ORDER BY c.id`,
      )
      .all() as { state_json: string; entity_json: string }[];
    return rows.map((row) => ({
      state: JSON.parse(row.state_json) as ImprovementState,
      candidate: JSON.parse(row.entity_json) as Candidate,
    }));
  }
}
