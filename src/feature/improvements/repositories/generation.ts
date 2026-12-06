import type { Database } from '../../../platform/sqlite/index.ts';
import type { ImprovementState } from '../types/state.ts';
import type { GenerationIntent } from '../types/generation-intent.ts';

/** Storage primitives; publication joins the state service's existing transaction. */
export class GenerationRepository {
  private readonly database: Database;
  constructor(database: Database) {
    this.database = database;
  }

  pending(): ImprovementState[] {
    return (
      this.database
        .prepare(
          `SELECT DISTINCT improvements.state_json FROM improvements
        JOIN improvement_intents ON improvements.id = improvement_intents.improvement_id
        WHERE improvements.stage = 'generating' AND improvement_intents.id LIKE 'prepare:%'
        ORDER BY improvements.id`,
        )
        .all() as { state_json: string }[]
    ).map((row) => JSON.parse(row.state_json) as ImprovementState);
  }

  get(id: string): GenerationIntent | undefined {
    const row = this.database
      .prepare('SELECT record_json FROM improvement_generation_intents WHERE id = ?')
      .get(id) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as GenerationIntent) : undefined;
  }

  claim(record: GenerationIntent): GenerationIntent {
    this.database
      .prepare('INSERT OR IGNORE INTO improvement_generation_intents VALUES (?, ?, ?)')
      .run(record.id, record.improvementId, JSON.stringify(record));
    return this.get(record.id)!;
  }

  write(record: GenerationIntent): void {
    this.database
      .prepare('UPDATE improvement_generation_intents SET record_json = ? WHERE id = ?')
      .run(JSON.stringify(record), record.id);
  }

  fingerprint(key: string): { candidate_id: string; improvement_id: string } | undefined {
    return this.database
      .prepare(
        'SELECT candidate_id, improvement_id FROM improvement_candidate_fingerprints WHERE fingerprint = ?',
      )
      .get(key) as { candidate_id: string; improvement_id: string } | undefined;
  }

  writePublication(key: string, candidateId: string, record: GenerationIntent): void {
    this.database
      .prepare('INSERT INTO improvement_candidate_fingerprints VALUES (?, ?, ?)')
      .run(key, candidateId, record.improvementId);
    this.writeSource(record, candidateId);
    this.write({ ...record, status: 'published', candidateId });
  }

  writeReevaluation(key: string, candidateId: string, record: GenerationIntent): void {
    this.database
      .prepare(
        'UPDATE improvement_candidate_fingerprints SET candidate_id = ?, improvement_id = ? WHERE fingerprint = ?',
      )
      .run(candidateId, record.improvementId, key);
    this.writeSource(record, candidateId);
    this.write({ ...record, status: 'published', candidateId });
  }

  writeSource(record: GenerationIntent, candidateId: string): void {
    this.database
      .prepare('INSERT OR IGNORE INTO improvement_candidate_sources VALUES (?, ?, ?)')
      .run(record.id, candidateId, record.hypothesisId);
  }

  rejected(): ImprovementState[] {
    return (
      this.database
        .prepare("SELECT state_json FROM improvements WHERE stage = 'rejected'")
        .all() as { state_json: string }[]
    ).map((row) => JSON.parse(row.state_json) as ImprovementState);
  }

  writeSuppression(
    decision: string,
    scope: string,
    pattern: string,
    operation: string,
    roots: string[],
  ): void {
    this.database
      .prepare('INSERT OR IGNORE INTO improvement_candidate_suppressions VALUES (?, ?, ?, ?, ?)')
      .run(decision, scope, pattern, operation, JSON.stringify(roots));
  }

  suppressions(
    scope: string,
    pattern: string,
    operation?: string,
  ): { decision_id: string; roots: string[] }[] {
    return this.readSuppressions(scope, pattern, operation, true);
  }

  /** Reset removes blocking, not the historical link to an immutable refusal. */
  suppressionHistory(scope: string, pattern: string, operation?: string) {
    return this.readSuppressions(scope, pattern, operation, false);
  }

  private readSuppressions(
    scope: string,
    pattern: string,
    operation: string | undefined,
    activeOnly: boolean,
  ): { decision_id: string; roots: string[] }[] {
    return (
      this.database
        .prepare(
          `SELECT decision_id, roots_json FROM improvement_candidate_suppressions s WHERE scope = ? AND (pattern_key = ? OR operation_json = ?)
          AND (? = 0 OR NOT EXISTS (SELECT 1 FROM improvement_suppression_resets r WHERE r.decision_id = s.decision_id))`,
        )
        .all(scope, pattern, operation ?? '', Number(activeOnly)) as {
        decision_id: string;
        roots_json: string;
      }[]
    ).map((row) => ({
      decision_id: row.decision_id,
      roots: JSON.parse(row.roots_json) as string[],
    }));
  }
}
