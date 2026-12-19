import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Real private storage for the managed Claude/OpenCode fakes; legacy calls stay unchanged. */
export function managedHistory(
  mode: string | undefined,
  args: string[],
  environment: NodeJS.ProcessEnv,
  prompt: string,
) {
  const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const claude =
    mode === 'claude' &&
    environment.CLAUDE_CONFIG_DIR &&
    existsSync(join(environment.CLAUDE_CONFIG_DIR, '.aip-generation'));
  const databasePath = mode === 'opencode' ? environment.OPENCODE_DB : undefined;
  if (!claude && !databasePath) return null;
  const home = claude ? environment.CLAUDE_CONFIG_DIR! : dirname(databasePath!);
  const resume = option(claude ? '--resume' : '-s') ?? null;
  const marker = environment.AIP_FAKE_STATE
    ? join(environment.AIP_FAKE_STATE, 'first-managed-session')
    : null;
  const first =
    !claude && marker && !existsSync(marker) ? environment.AIP_FAKE_FIRST_SESSION_ID : undefined;
  if (first && marker) writeFileSync(marker, first);
  const sessionId = resume ?? (claude ? option('--session-id')! : (first ?? `ses_${randomUUID()}`));
  const historyFile = claude
    ? join(home, 'projects', 'fake-worktree', `${sessionId}.jsonl`)
    : join(home, 'fake-history', `${sessionId}.jsonl`);
  if (resume && !existsSync(historyFile)) throw new Error(`no history for ${resume}`);
  const history = existsSync(historyFile)
    ? readFileSync(historyFile, 'utf8').split('\n').filter(Boolean)
    : [];
  mkdirSync(dirname(historyFile), { recursive: true });
  appendFileSync(historyFile, `${JSON.stringify({ role: 'user', content: prompt, prompt })}\n`);
  if (databasePath) {
    const db = new DatabaseSync(databasePath);
    try {
      if (environment.AIP_FAKE_OPENCODE_V2 === '1') {
        // Model the current private ledger used by the tree-usage reader. Keep the
        // default fixture on the legacy layout for history compatibility tests.
        db.exec(`
          CREATE TABLE IF NOT EXISTS session_v2 (id TEXT PRIMARY KEY, parent_id TEXT);
          CREATE TABLE IF NOT EXISTS session_message
            (id TEXT PRIMARY KEY, session_id TEXT, seq INTEGER, type TEXT, data TEXT);
          CREATE TABLE IF NOT EXISTS session_part
            (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, data TEXT);
        `);
        db.prepare('INSERT OR IGNORE INTO session_v2 (id) VALUES (?)').run(sessionId);
        db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run(
          randomUUID(),
          sessionId,
          history.length,
          'user',
          JSON.stringify({ text: prompt }),
        );
        return { home, resume, sessionId, historyFile, historyBefore: history.length, history };
      }
      db.exec('CREATE TABLE IF NOT EXISTS session (id TEXT PRIMARY KEY)');
      db.exec(
        'CREATE TABLE IF NOT EXISTS message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT)',
      );
      db.exec(
        'CREATE TABLE IF NOT EXISTS part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, data TEXT)',
      );
      db.prepare('INSERT OR IGNORE INTO session (id) VALUES (?)').run(sessionId);
      const messageId = randomUUID();
      db.prepare('INSERT INTO message VALUES (?, ?, ?)').run(
        messageId,
        sessionId,
        JSON.stringify({ role: 'user' }),
      );
      db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)').run(
        randomUUID(),
        messageId,
        sessionId,
        JSON.stringify({ type: 'text', text: prompt }),
      );
    } finally {
      db.close();
    }
  }
  return { home, resume, sessionId, historyFile, historyBefore: history.length, history };
}
