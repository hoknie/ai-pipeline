export const IMPROVEMENT_GENERATION_CALL_MIGRATION = `
  CREATE TABLE improvement_generation_calls (
    id TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    status TEXT NOT NULL,
    result_json TEXT NOT NULL
  );
`;
