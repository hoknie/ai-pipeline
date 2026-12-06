import type { Database } from '../../../platform/sqlite/index.ts';
import { conflict } from '../../../platform/errors/index.ts';
import { canonical } from '../types/canonical.ts';
import type { DecisionPreview, DecisionConfirmation } from '../types/decisions.ts';

export class DecisionPreviewsRepository {
  private readonly database: Database;
  constructor(database: Database) {
    this.database = database;
  }
  find(proposalId: string, digest: string): DecisionPreview | undefined {
    const row = this.database
      .prepare(
        'SELECT preview_json FROM improvement_decision_previews WHERE proposal_id = ? AND digest = ?',
      )
      .get(proposalId, digest) as { preview_json: string } | undefined;
    return row && (JSON.parse(row.preview_json) as DecisionPreview);
  }
  latest(proposalId: string, revision: number): DecisionPreview | undefined {
    const row = this.database
      .prepare(
        'SELECT preview_json FROM improvement_decision_previews WHERE proposal_id = ? AND revision = ? ORDER BY rowid DESC LIMIT 1',
      )
      .get(proposalId, revision) as { preview_json: string } | undefined;
    return row && (JSON.parse(row.preview_json) as DecisionPreview);
  }
  save(preview: DecisionPreview): void {
    this.database
      .prepare('INSERT OR IGNORE INTO improvement_decision_previews VALUES (?, ?, ?, ?)')
      .run(
        preview.proposalId,
        preview.previewDigest,
        preview.expectedRevision,
        JSON.stringify(preview),
      );
  }
  confirmation(id: string): DecisionConfirmation | undefined {
    const row = this.database
      .prepare('SELECT confirmation_json FROM improvement_decision_confirmations WHERE id = ?')
      .get(id) as { confirmation_json: string } | undefined;
    return row && (JSON.parse(row.confirmation_json) as DecisionConfirmation);
  }
  saveConfirmation(id: string, value: DecisionConfirmation): void {
    this.database
      .prepare('INSERT INTO improvement_decision_confirmations VALUES (?, ?, ?)')
      .run(id, value.expiresAt, JSON.stringify(value));
  }
  pruneConfirmations(now: number): void {
    this.database
      .prepare('DELETE FROM improvement_decision_confirmations WHERE expires_at <= ?')
      .run(now);
  }
  confirmationCount(): number {
    return (
      this.database
        .prepare('SELECT COUNT(*) AS n FROM improvement_decision_confirmations')
        .get() as { n: number }
    ).n;
  }
  requestFingerprint(id: string): string | undefined {
    return (
      this.database
        .prepare('SELECT fingerprint FROM improvement_decision_requests WHERE request_id = ?')
        .get(id) as { fingerprint: string } | undefined
    )?.fingerprint;
  }
  bindRequest(id: string, fingerprint: string, receiptId: string): void {
    this.database.transaction(() => {
      this.database
        .prepare('INSERT OR IGNORE INTO improvement_decision_requests VALUES (?, ?, ?)')
        .run(id, fingerprint, receiptId);
      const bound = this.database
        .prepare(
          'SELECT fingerprint, receipt_id FROM improvement_decision_requests WHERE request_id = ?',
        )
        .get(id) as { fingerprint: string; receipt_id: string };
      const current = canonical({
        ...JSON.parse(bound.fingerprint),
        repository: JSON.parse(fingerprint).repository,
      });
      if (current !== fingerprint || bound.receipt_id !== receiptId)
        throw conflict('improvements.request', 'Request ID belongs to a different decision');
    });
  }
}
