import { createHash } from 'node:crypto';
import type { Database } from '../../../platform/sqlite/index.ts';
import type { ImprovementState } from '../types/index.ts';

/** Durable inbox of the candidate-preparation stage, keyed by the hypothesis id. */
export class HypothesisHandoffRepository {
  private readonly database: Database;
  constructor(database: Database) {
    this.database = database;
  }

  pending(): ImprovementState[] {
    // Claim completion may not have persisted its result before an operator rejects it.
    // The improvement identity is already durable and derived from the immutable claim id.
    const rejected = this.database
      .prepare(
        `SELECT id FROM improvement_detection_claims
        WHERE json_extract(claim_json, '$.status') = 'rejected'`,
      )
      .all() as { id: string }[];
    const rejectedImprovements = new Set(
      rejected.map(({ id }) => `detected:${createHash('sha256').update(id).digest('hex')}`),
    );
    const rows = this.database
      .prepare(
        `
      SELECT DISTINCT improvements.state_json FROM improvement_intents
      JOIN improvements ON improvements.id = improvement_intents.improvement_id
      WHERE improvements.stage = 'hypothesis'
        AND NOT EXISTS (
          SELECT 1 FROM improvement_detection_claims
          WHERE json_extract(claim_json, '$.status') = 'rejected'
            AND json_extract(claim_json, '$.result.hypothesisId') IN (
              SELECT json_extract(value, '$.id')
              FROM json_each(improvements.state_json, '$.entities')
            )
        )
        AND json_extract(improvement_intents.intent_json, '$.kind') = 'generation'
      ORDER BY improvements.id
    `,
      )
      .all() as { state_json: string }[];
    return rows
      .map((row) => JSON.parse(row.state_json) as ImprovementState)
      .filter((state) => !rejectedImprovements.has(state.id));
  }
}
