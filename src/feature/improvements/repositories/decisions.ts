import type { Database } from '../../../platform/sqlite/index.ts';
import type { ActiveImprovementOverlay, DecisionReceipt } from '../types/decisions.ts';

export class ImprovementDecisionsRepository {
  private readonly database: Database;
  constructor(database: Database) {
    this.database = database;
  }

  proposal(id: string) {
    return this.database
      .prepare('SELECT improvement_id FROM improvement_proposals WHERE id = ?')
      .get(id) as { improvement_id: string } | undefined;
  }
  receipt(id: string): DecisionReceipt | undefined {
    const row = this.database
      .prepare('SELECT receipt_json FROM improvement_decision_receipts WHERE id = ?')
      .get(id) as { receipt_json: string } | undefined;
    return row && (JSON.parse(row.receipt_json) as DecisionReceipt);
  }
  history(proposalId: string): DecisionReceipt[] {
    return (
      this.database
        .prepare(
          'SELECT receipt_json FROM improvement_decision_receipts WHERE proposal_id = ? ORDER BY rowid',
        )
        .all(proposalId) as { receipt_json: string }[]
    ).map((row) => JSON.parse(row.receipt_json) as DecisionReceipt);
  }
  request(id: string) {
    return this.database
      .prepare(
        'SELECT fingerprint, receipt_id FROM improvement_decision_requests WHERE request_id = ?',
      )
      .get(id) as { fingerprint: string; receipt_id: string } | undefined;
  }
  decided(proposal: string): DecisionReceipt | undefined {
    const row = this.database
      .prepare(
        "SELECT receipt_json FROM improvement_decision_receipts WHERE proposal_id = ? AND action IN ('accept', 'reject')",
      )
      .get(proposal) as { receipt_json: string } | undefined;
    return row && (JSON.parse(row.receipt_json) as DecisionReceipt);
  }
  action(proposal: string, action: string): DecisionReceipt | undefined {
    const row = this.database
      .prepare(
        'SELECT receipt_json FROM improvement_decision_receipts WHERE proposal_id = ? AND action = ?',
      )
      .get(proposal, action) as { receipt_json: string } | undefined;
    return row && (JSON.parse(row.receipt_json) as DecisionReceipt);
  }
  writeRequest(requestId: string, fingerprint: string, receiptId: string): void {
    this.database
      .prepare('INSERT INTO improvement_decision_requests VALUES (?, ?, ?)')
      .run(requestId, fingerprint, receiptId);
  }
  writeReceipt(receipt: DecisionReceipt, fingerprint: string): void {
    this.database
      .prepare('INSERT INTO improvement_decision_receipts VALUES (?, ?, ?, ?, ?)')
      .run(receipt.id, receipt.proposalId, receipt.action, fingerprint, JSON.stringify(receipt));
    this.writeRequest(receipt.requestId, fingerprint, receipt.id);
  }
  active(repository: string): ActiveImprovementOverlay[] {
    return (
      this.database
        .prepare(
          'SELECT overlay_json FROM improvement_active_overlays WHERE repository = ? ORDER BY pipeline',
        )
        .all(repository) as { overlay_json: string }[]
    ).map((row) => JSON.parse(row.overlay_json) as ActiveImprovementOverlay);
  }
  writeOverlay(overlay: ActiveImprovementOverlay): void {
    this.database
      .prepare('INSERT INTO improvement_active_overlays VALUES (?, ?, ?, ?)')
      .run(overlay.repository, overlay.pipeline, overlay.decisionId, JSON.stringify(overlay));
  }
  deleteOverlay(decisionId: string): void {
    this.database
      .prepare('DELETE FROM improvement_active_overlays WHERE decision_id = ?')
      .run(decisionId);
  }
  writeReset(decisionId: string, receiptId: string): void {
    this.database
      .prepare('INSERT INTO improvement_suppression_resets VALUES (?, ?)')
      .run(decisionId, receiptId);
  }
}
