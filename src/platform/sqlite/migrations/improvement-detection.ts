export const IMPROVEMENT_DETECTION_MIGRATION = `
CREATE TABLE improvement_terminal_facts (
  id TEXT PRIMARY KEY, pattern_key TEXT NOT NULL, repository TEXT NOT NULL,
  pipeline TEXT NOT NULL, occurred_at INTEGER NOT NULL, fact_json TEXT NOT NULL
);
CREATE INDEX improvement_facts_scope ON improvement_terminal_facts(repository, pipeline, occurred_at);
CREATE INDEX improvement_facts_pattern ON improvement_terminal_facts(pattern_key, occurred_at);
CREATE TABLE improvement_detection_watermarks (stream TEXT PRIMARY KEY, watermark INTEGER NOT NULL);
CREATE TABLE improvement_detection_patterns (pattern_key TEXT PRIMARY KEY, memory_json TEXT NOT NULL);
CREATE TABLE improvement_detection_claims (
  id TEXT PRIMARY KEY, pattern_key TEXT NOT NULL, claim_json TEXT NOT NULL
);
CREATE INDEX improvement_claims_pattern ON improvement_detection_claims(pattern_key);
CREATE TABLE improvement_detection_resets (
  id INTEGER PRIMARY KEY, pattern_key TEXT NOT NULL, actor TEXT NOT NULL,
  reason TEXT NOT NULL, at INTEGER NOT NULL
);
`;
