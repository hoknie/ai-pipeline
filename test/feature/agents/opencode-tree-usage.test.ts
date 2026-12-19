import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { createOpencodeRuntime } from '../../../src/feature/agents/clients/opencode/runtime.ts';
import { conversationContext } from './conversation-context.ts';

function step(messageID: string, sessionID = 'root') {
  return JSON.stringify({
    type: 'step_finish',
    sessionID: 'root',
    part: { type: 'step-finish', sessionID, messageID, tokens: { input: 10, output: 3 } },
  });
}

it.each([true, false])(
  'accounts for nested OpenCode work once across resume and EOF (observations %s)',
  (enabled) => {
    const context = conversationContext('opencode');
    const dir = context.conversationDirectory!;
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, 'opencode.db'));
    try {
      db.exec(`CREATE TABLE session_v2(id TEXT PRIMARY KEY,parent_id TEXT);
      CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,data TEXT);
      INSERT INTO session_v2 VALUES ('root',NULL),('child','root'),('nested','child'),('other',NULL);`);
      const insert = db.prepare('INSERT INTO session_message VALUES (?,?,?,?)');
      const data = JSON.stringify({
        tokens: { input: 5, output: 1, reasoning: 2, cache: { read: 1000, write: 2 } },
      });
      insert.run('before', 'child', 'assistant', data);
      const runtime = createOpencodeRuntime();
      const p = runtime.createParser(enabled, dir);
      insert.run('a', 'root', 'assistant', data);
      insert.run('b', 'child', 'assistant', data);
      insert.run('c', 'nested', 'assistant', data);
      insert.run('d', 'other', 'assistant', data);
      insert.run('e', 'root', 'compaction', data);
      p.push(step('a'));
      p.push(step('a'));
      p.push(step('b', 'child'));
      expect(p.usage()).toEqual({ inputTokens: 31, outputTokens: 12 });
      if (enabled)
        expect(p.observations!().at(-1)).toMatchObject({ kind: 'output_tokens', value: 12 });
      insert.run('pending', 'child', 'assistant', '{}');
      insert.run('next', 'nested', 'compaction', data);
      p.push(step('f'));
      if (enabled) expect(p.measuredUsage!()).toBeNull();
      db.prepare("UPDATE session_message SET data=? WHERE id='pending'").run(data);
      p.finish!();
      p.finish!();
      expect(p.outcome().usage).toEqual({ inputTokens: 55, outputTokens: 21 });
      if (enabled) expect(p.measuredUsage!()).toEqual(p.usage());
      else expect(p.measuredUsage).toBeUndefined();
      const resumed = runtime.createParser(enabled, dir);
      resumed.push(step('g'));
      resumed.finish!();
      expect(resumed.usage()).toEqual({ inputTokens: 10, outputTokens: 3 });
    } finally {
      db.close();
      rmSync(context.root, { recursive: true, force: true });
    }
  },
);
