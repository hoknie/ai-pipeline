export const IMPROVEMENT_PROBE_INTENTS_MIGRATION = `
  CREATE TABLE improvement_probe_intents (
    id TEXT PRIMARY KEY,
    improvement_id TEXT NOT NULL,
    candidate_id TEXT NOT NULL,
    record_json TEXT NOT NULL
  );
  CREATE INDEX improvement_probe_intents_pending
    ON improvement_probe_intents (improvement_id, candidate_id);
`;
