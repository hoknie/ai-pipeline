export const IMPROVEMENT_DECISIONS_MIGRATION = `
CREATE TABLE IF NOT EXISTS improvement_decision_receipts (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL,
  action TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  UNIQUE(proposal_id, action)
);
CREATE UNIQUE INDEX IF NOT EXISTS improvement_one_decision ON improvement_decision_receipts(proposal_id)
  WHERE action IN ('accept', 'reject');
CREATE TABLE IF NOT EXISTS improvement_decision_requests (
  request_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  receipt_id TEXT NOT NULL REFERENCES improvement_decision_receipts(id)
);
CREATE TABLE IF NOT EXISTS improvement_active_overlays (
  repository TEXT NOT NULL,
  pipeline TEXT NOT NULL,
  decision_id TEXT PRIMARY KEY REFERENCES improvement_decision_receipts(id),
  overlay_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS improvement_suppression_resets (
  decision_id TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL REFERENCES improvement_decision_receipts(id)
);
`;

export const IMPROVEMENT_DECISION_PREVIEWS_MIGRATION = `
CREATE TABLE IF NOT EXISTS improvement_decision_previews (
  proposal_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  revision INTEGER NOT NULL,
  preview_json TEXT NOT NULL,
  PRIMARY KEY(proposal_id, digest)
);
`;

export const IMPROVEMENT_CONFIRMATIONS_MIGRATION = `
CREATE TABLE IF NOT EXISTS improvement_decision_confirmations (
  id TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  confirmation_json TEXT NOT NULL
);
`;
