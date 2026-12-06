import type { Database } from '../../../../platform/sqlite/index.ts';
import type { VerificationReceiptV1 } from '../../types/verification/receipt.ts';

/** Part of the enclosing run transaction; output bytes never enter this table. */
export function writeVerificationReceipts(
  database: Database,
  receipts: VerificationReceiptV1[],
): void {
  const statement = database.prepare(`
    INSERT INTO verification_receipts(id, run_id, invocation_id, receipt_json) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET receipt_json = excluded.receipt_json
    WHERE verification_receipts.run_id = excluded.run_id
      AND verification_receipts.invocation_id = excluded.invocation_id
  `);
  for (const receipt of receipts)
    statement.run(
      receipt.id,
      receipt.runId,
      receipt.provenance.invocationId,
      JSON.stringify(receipt),
    );
}

export function readVerificationReceipts(
  database: Database,
  runId: string,
): VerificationReceiptV1[] {
  const rows = database
    .prepare('SELECT receipt_json FROM verification_receipts WHERE run_id = ? ORDER BY rowid')
    .all(runId) as { receipt_json: string }[];
  return rows.map((row) => JSON.parse(row.receipt_json) as VerificationReceiptV1);
}
