export const INITIAL_MIGRATION = `
  CREATE INDEX runs_by_created ON runs (created_at);
  CREATE TABLE groups (
    run_id TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    position INTEGER NOT NULL,
    title TEXT NOT NULL,
    task TEXT NOT NULL,
    status TEXT NOT NULL,
    pending_json TEXT,
    rejections_json TEXT NOT NULL,
    question TEXT,
    reason TEXT,
    warnings_json TEXT NOT NULL,
    decisions_json TEXT NOT NULL,
    conflict_files_json TEXT NOT NULL,
    merge_seq INTEGER,
    merge_in_flight INTEGER NOT NULL,
    update_on_conflict INTEGER NOT NULL,
    PRIMARY KEY (run_id, slug)
  );
  CREATE TABLE attempts (
    run_id TEXT NOT NULL,
    group_slug TEXT NOT NULL,
    seq INTEGER NOT NULL,
    step_id TEXT NOT NULL,
    step_index INTEGER NOT NULL,
    round INTEGER NOT NULL,
    specialist TEXT NOT NULL,
    runtime TEXT NOT NULL,
    model TEXT,
    status TEXT NOT NULL,
    input_json TEXT NOT NULL,
    resume_session TEXT,
    session_id TEXT,
    report_json TEXT,
    reason_json TEXT,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    usage_json TEXT,
    proposal_json TEXT,
    PRIMARY KEY (run_id, group_slug, seq),
    FOREIGN KEY (run_id, group_slug) REFERENCES groups (run_id, slug) ON DELETE CASCADE
  );
`;
