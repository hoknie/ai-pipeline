export const IMPROVEMENT_CANDIDATE_MIGRATION = `
  CREATE TABLE improvement_generation_intents (
    id TEXT PRIMARY KEY,
    improvement_id TEXT NOT NULL,
    record_json TEXT NOT NULL
  );
  CREATE TABLE improvement_candidate_fingerprints (
    fingerprint TEXT PRIMARY KEY,
    candidate_id TEXT NOT NULL,
    improvement_id TEXT NOT NULL
  );
  CREATE TABLE improvement_candidate_sources (
    intent_id TEXT PRIMARY KEY,
    candidate_id TEXT NOT NULL,
    hypothesis_id TEXT NOT NULL
  );
  CREATE TABLE improvement_candidate_suppressions (
    decision_id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    pattern_key TEXT NOT NULL,
    operation_json TEXT NOT NULL,
    roots_json TEXT NOT NULL
  );
`;
