export const IMPROVEMENT_ENTITIES_MIGRATION = `
  CREATE TABLE improvements (
    id TEXT PRIMARY KEY,
    repository TEXT NOT NULL,
    pipeline TEXT NOT NULL,
    rev INTEGER NOT NULL CHECK (rev > 0),
    stage TEXT NOT NULL,
    reason_code TEXT,
    state_json TEXT NOT NULL
  );
  CREATE INDEX improvements_scope ON improvements (repository, pipeline, stage, id);
  CREATE TABLE improvement_events (
    event_id TEXT PRIMARY KEY,
    improvement_id TEXT NOT NULL REFERENCES improvements(id),
    fingerprint TEXT NOT NULL,
    revision INTEGER NOT NULL,
    history_json TEXT NOT NULL,
    result_json TEXT NOT NULL,
    UNIQUE(improvement_id, revision)
  );
  CREATE TABLE improvement_intents (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL UNIQUE REFERENCES improvement_events(event_id),
    improvement_id TEXT NOT NULL REFERENCES improvements(id),
    intent_json TEXT NOT NULL
  );
  CREATE TABLE improvement_problems (
    id TEXT PRIMARY KEY,
    improvement_id TEXT NOT NULL UNIQUE REFERENCES improvements(id),
    entity_json TEXT NOT NULL
  );
  CREATE TABLE improvement_hypotheses (
    id TEXT PRIMARY KEY,
    improvement_id TEXT NOT NULL UNIQUE REFERENCES improvements(id),
    predecessor_id TEXT NOT NULL REFERENCES improvement_problems(id),
    entity_json TEXT NOT NULL
  );
  CREATE TABLE improvement_candidates (
    id TEXT PRIMARY KEY,
    improvement_id TEXT NOT NULL UNIQUE REFERENCES improvements(id),
    predecessor_id TEXT NOT NULL REFERENCES improvement_hypotheses(id),
    entity_json TEXT NOT NULL
  );
  CREATE TABLE improvement_experiments (
    id TEXT PRIMARY KEY,
    improvement_id TEXT NOT NULL UNIQUE REFERENCES improvements(id),
    predecessor_id TEXT NOT NULL REFERENCES improvement_candidates(id),
    entity_json TEXT NOT NULL
  );
  CREATE TABLE improvement_proposals (
    id TEXT PRIMARY KEY,
    improvement_id TEXT NOT NULL UNIQUE REFERENCES improvements(id),
    predecessor_id TEXT NOT NULL REFERENCES improvement_experiments(id),
    entity_json TEXT NOT NULL
  );
  CREATE TABLE improvement_decisions (
    id TEXT PRIMARY KEY,
    improvement_id TEXT NOT NULL UNIQUE REFERENCES improvements(id),
    predecessor_id TEXT NOT NULL REFERENCES improvement_proposals(id),
    entity_json TEXT NOT NULL
  );
`;
