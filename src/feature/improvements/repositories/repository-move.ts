import type { Database } from '../../../platform/sqlite/index.ts';

const areas = [
  ['improvements', 'id', ['repository', 'state_json']],
  ['improvement_events', 'event_id', ['fingerprint', 'history_json', 'result_json']],
  ['improvement_intents', 'id', ['intent_json']],
  ['improvement_probe_intents', 'id', ['record_json']],
  ...['problems', 'hypotheses', 'candidates', 'experiments', 'proposals', 'decisions'].map(
    (kind) => [`improvement_${kind}`, 'id', ['entity_json']] as const,
  ),
  ['improvement_terminal_facts', 'id', ['repository', 'pattern_key', 'fact_json']],
  ['improvement_detection_patterns', 'pattern_key', ['pattern_key', 'memory_json']],
  ['improvement_detection_claims', 'id', ['pattern_key', 'claim_json']],
  ['improvement_detection_resets', 'id', ['pattern_key']],
  ['improvement_detection_watermarks', 'stream', ['stream']],
  ['improvement_candidate_suppressions', 'decision_id', ['scope', 'pattern_key']],
  ['improvement_analysis_dispatches', 'id', ['fingerprint', 'result_json']],
  ['improvement_agent_budgets', 'rowid', ['repository', 'fingerprint']],
] as const;

export interface MoveRecord {
  table: string;
  key: string;
  identity: string | number;
  values: Record<string, string>;
}

/** Only improvements-owned storage; writes participate in the caller's move transaction. */
export class ImprovementRepositoryMoveRepository {
  private readonly database: Database;
  constructor(database: Database) {
    this.database = database;
  }

  pendingAnalysisFingerprints(): string[] {
    const rows = this.database
      .prepare(
        "SELECT fingerprint FROM improvement_analysis_dispatches WHERE status IN ('prepared', 'running')",
      )
      .all() as { fingerprint: string }[];
    return rows.map((row) => row.fingerprint);
  }

  hasActiveDecisions(repository: string): boolean {
    return (
      this.database
        .prepare(
          `SELECT 1 FROM improvement_decision_receipts d
         WHERE json_extract(d.receipt_json, '$.preview.repository') = ?
           AND d.action IN ('accept', 'reject')
           AND NOT EXISTS (
             SELECT 1 FROM improvement_decision_receipts control
             WHERE json_extract(control.receipt_json, '$.decisionId') = d.id
               AND control.action IN ('rollback', 'reset')
           ) LIMIT 1`,
        )
        .get(repository) !== undefined
    );
  }

  records(): MoveRecord[] {
    return areas.flatMap(([table, key, columns]) => {
      const rows = this.database
        .prepare(`SELECT ${key} AS identity, ${columns.join(', ')} FROM ${table}`)
        .all() as { identity: string | number; [column: string]: string | number }[];
      return rows.map((row) => ({
        table,
        key,
        identity: row.identity,
        values: Object.fromEntries(columns.map((column) => [column, String(row[column])])),
      }));
    });
  }

  writeRecord(record: MoveRecord, values: Record<string, string>): void {
    const columns = Object.keys(values);
    this.database
      .prepare(
        `UPDATE ${record.table} SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE ${record.key} = ?`,
      )
      .run(...columns.map((column) => values[column]!), record.identity);
  }
}
