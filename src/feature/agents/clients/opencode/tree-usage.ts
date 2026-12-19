import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { OutputParser } from '../../types/index.ts';

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const counters = z.object({
  input: count,
  output: count,
  reasoning: count.optional(),
  cache: z.object({ write: count.optional() }).optional(),
});
const finish = z.object({
  type: z.enum(['step_finish', 'step-finish']),
  sessionID: z.string().optional(),
  messageID: z.string().optional(),
  part: z.object({ messageID: z.string().optional(), sessionID: z.string().optional() }).optional(),
});

function read<T>(path: string, query: (db: DatabaseSync) => T) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return query(db);
  } finally {
    db.close();
  }
}

// The private DB survives a resume. Ignore messages that existed before spawn.
// Only project counters, never tool content, into the same stream used for budgets.
export function withTreeUsage(parser: OutputParser, directory: string): OutputParser {
  const path = join(directory, 'opencode.db');
  let cursor = 0;
  try {
    if (existsSync(path))
      cursor = read(path, (db) =>
        Number(db.prepare('SELECT coalesce(max(rowid), 0) AS n FROM session_message').get()!.n),
      );
  } catch {
    // A legacy database has no v2 message ledger. Never replay its history.
    if (!parser.measuredUsage) return parser;
    return { ...parser, measuredUsage: () => null };
  }
  const seen = new Set<string>();
  const tree = track(parser, path, cursor, seen);
  return {
    ...parser,
    usage: () => parser.usage(),
    outcome: () => parser.outcome(),
    ...(parser.measuredUsage && {
      measuredUsage: () => (tree.incomplete() ? null : parser.measuredUsage!()),
    }),
    push(line) {
      if (!line.includes('step_finish') && !line.includes('step-finish')) return parser.push(line);
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        return parser.push(line);
      }
      const result = finish.safeParse(value);
      if (!result.success) return parser.push(line);
      const event = result.data;
      const id = event.part?.messageID ?? event.messageID;
      const session = event.part?.sessionID ?? event.sessionID;
      if (id && session) {
        const key = JSON.stringify([session, id]);
        if (seen.has(key)) return;
        seen.add(key);
      }
      parser.push(line);
      tree.collect(false);
    },
    finish: () => tree.collect(true),
  };
}

function track(parser: OutputParser, path: string, cursor: number, seen: Set<string>) {
  let incomplete = false;
  let active = false;
  function collect(final: boolean) {
    const root = parser.outcome().sessionId;
    if (!root || !existsSync(path)) {
      if (active) incomplete = true;
      return;
    }
    try {
      const rows = read(path, (db) =>
        db
          .prepare(
            `
        WITH RECURSIVE tree(id) AS (
          SELECT id FROM session_v2 WHERE id = ?
          UNION SELECT child.id FROM session_v2 child JOIN tree ON child.parent_id = tree.id
        )
        SELECT rowid AS n, id, session_id, type, json_extract(data, '$.tokens') AS tokens
        FROM session_message WHERE rowid > ? AND session_id IN tree
          AND (type = 'compaction' OR (type = 'assistant' AND session_id <> ?))
        ORDER BY rowid`,
          )
          .all(root, cursor, root),
      );
      active = true;
      let input = 0,
        output = 0,
        pending = false,
        changed = false;
      for (const row of rows) {
        const key = JSON.stringify([row.session_id, row.id]);
        if (!seen.has(key)) {
          const parsed = counters.safeParse(
            typeof row.tokens === 'string' ? JSON.parse(row.tokens) : null,
          );
          if (!parsed.success) {
            // A parallel child can still be streaming when its parent finishes a turn.
            pending = true;
            continue;
          }
          const t = parsed.data;
          input += t.input + (t.cache?.write ?? 0);
          output += t.output + (t.reasoning ?? 0);
          seen.add(key);
          changed = true;
        }
        if (!pending) cursor = Number(row.n);
      }
      incomplete = pending;
      if (changed) parser.push(JSON.stringify({ type: 'step_finish', tokens: { input, output } }));
    } catch {
      if (active || final) incomplete = true;
    }
  }
  return { collect, incomplete: () => incomplete };
}
