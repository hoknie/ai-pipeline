export const VERIFICATION_RECEIPTS_MIGRATION = `
  ALTER TABLE runs ADD COLUMN verification_policy_json TEXT;
  CREATE TABLE IF NOT EXISTS verification_receipts (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    invocation_id TEXT NOT NULL UNIQUE,
    receipt_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS verification_receipts_run ON verification_receipts(run_id);
`;
