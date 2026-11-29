export const IMPROVEMENT_ANALYSIS_MIGRATION = `
  CREATE TABLE improvement_analysis_dispatches (
    id TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    status TEXT NOT NULL,
    result_json TEXT NOT NULL
  );
`;
