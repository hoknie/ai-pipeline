export const IMPROVEMENT_BUDGET_MIGRATION = `
ALTER TABLE probe_admissions ADD COLUMN repository TEXT;
ALTER TABLE probe_admissions ADD COLUMN operation TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE probe_admissions ADD COLUMN fingerprint TEXT;
UPDATE probe_admissions SET repository =
  (SELECT repository FROM runs WHERE runs.id = probe_admissions.root_run_id);
CREATE INDEX probe_admissions_window ON probe_admissions(admitted_at, repository);
CREATE TABLE improvement_agent_budgets (
  id TEXT NOT NULL,
  stage TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  repository TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  admitted_at INTEGER NOT NULL,
  timeout_ms INTEGER NOT NULL,
  reserved REAL NOT NULL,
  finished_at INTEGER,
  measured REAL,
  PRIMARY KEY(id, stage, attempt)
);
CREATE INDEX improvement_agent_budgets_window
  ON improvement_agent_budgets(stage, admitted_at, repository);
`;

/** Additive upgrade also preserves reservations created by the cost-only schema. */
export const IMPROVEMENT_TOKEN_BUDGET_MIGRATION = `
ALTER TABLE improvement_agent_budgets ADD COLUMN reserved_tokens INTEGER;
ALTER TABLE improvement_agent_budgets ADD COLUMN measured_tokens INTEGER;
ALTER TABLE probe_admissions ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
`;
