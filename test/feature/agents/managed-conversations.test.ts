import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createClaudeRuntime } from '../../../src/feature/agents/clients/claude/runtime.ts';
import { createOpencodeRuntime } from '../../../src/feature/agents/clients/opencode/runtime.ts';
import { conversationContext } from './conversation-context.ts';
import {
  checkpointHistory,
  preservedHistory,
} from '../../../src/feature/runs/services/effects/conversations/history.ts';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

describe('private managed primary-runtime conversations', () => {
  it('resumes inline OpenCode v2 history alongside legacy tables only while the exact session is intact', () => {
    const context = conversationContext('opencode');
    roots.push(context.root);
    const dir = context.conversationDirectory!;
    mkdirSync(dir, { recursive: true });
    const runtime = createOpencodeRuntime();
    const db = new DatabaseSync(join(dir, 'opencode.db'));
    try {
      db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY);
        CREATE TABLE session_v2 (id TEXT PRIMARY KEY);
        CREATE TABLE session_message (id TEXT, session_id TEXT, seq INTEGER, type TEXT, data TEXT);
        CREATE TABLE session_part (session_id TEXT, message_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, data TEXT);
        INSERT INTO session_v2 VALUES ('current'), ('other');
        INSERT INTO session_message VALUES ('m0','other',0,'user','{"text":"foreign"}')`);
      expect(runtime.canResume!(dir, 'current')).toBe(false);
      db.exec(`INSERT INTO session_message VALUES ('m1','current',1,'user','{"text":"task"}'),
        ('m2','current',2,'assistant','{"content":[{"type":"text","text":"done"}]}')`);
      checkpointHistory(runtime, dir, 'current', 3);
      db.exec("DELETE FROM session_message WHERE session_id = 'other'");
      expect(preservedHistory(runtime, dir, 'current', 3)).toBe(true);
      db.exec("INSERT INTO session_part VALUES ('current','m2',1,'text',NULL,'{}')");
      expect(preservedHistory(runtime, dir, 'current', 3)).toBe(false);
      checkpointHistory(runtime, dir, 'current', 4);
      db.exec("DELETE FROM session_message WHERE id='m2'");
      expect(preservedHistory(runtime, dir, 'current', 4)).toBe(false);
    } finally {
      db.close();
    }
  });

  it('isolates Claude history, checks the exact ID and refreshes worker configuration', () => {
    const context = conversationContext('claude');
    roots.push(context.root);
    context.environment = { CLAUDE_CONFIG_DIR: join(context.root, 'user-claude') };
    const runtime = createClaudeRuntime();
    const first = runtime.buildLaunch(context);
    const home = first.env.CLAUDE_CONFIG_DIR!;
    expect(home).toBe(join(context.conversationDirectory!, 'claude-home'));
    const history = join(home, 'projects', 'worktree', 'stored-id.jsonl');
    mkdirSync(dirname(history), { recursive: true });
    writeFileSync(history, '{"sessionId":"stored-id"}\n');
    expect(runtime.canResume!(context.conversationDirectory!, 'stored-id')).toBe(false);
    writeFileSync(history, '{"type":"user","message":{"role":"user","content":"Task"}}\n');
    expect(runtime.canResume!(context.conversationDirectory!, 'stored-id')).toBe(true);
    const firstHistory = readFileSync(history, 'utf8');
    writeFileSync(
      history,
      firstHistory + '{"type":"assistant","message":{"role":"assistant","content":"Finished"}}\n',
    );
    checkpointHistory(runtime, context.conversationDirectory!, 'stored-id', 1);
    expect(preservedHistory(runtime, context.conversationDirectory!, 'stored-id', 1)).toBe(true);
    writeFileSync(history, firstHistory);
    expect(runtime.canResume!(context.conversationDirectory!, 'stored-id')).toBe(true);
    expect(preservedHistory(runtime, context.conversationDirectory!, 'stored-id', 1)).toBe(false);
    expect(runtime.canResume!(context.conversationDirectory!, 'foreign-id')).toBe(false);
    const resumed = runtime.buildLaunch({
      ...context,
      resumeSession: 'stored-id',
      workerCommand: ['aip', 'mcp', '--worker', 'fresh-token', '--socket', '/new-socket'],
    });
    expect(resumed.args).toContain('--resume');
    expect(resumed.args).toContain('stored-id');
    expect(resumed.env.CLAUDE_CONFIG_DIR).toBe(home);
    expect(resumed.files.find((file) => file.path.endsWith('mcp.json'))!.content).toContain(
      'fresh-token',
    );
    expect(resumed.files.find((file) => file.path.endsWith('mcp.json'))!.content).not.toContain(
      'secret-token',
    );
    rmSync(history);
    expect(runtime.canResume!(context.conversationDirectory!, 'stored-id')).toBe(false);
  });

  it('refreshes only explicit temporary Claude credentials/settings under the existing inherit policy', () => {
    const context = conversationContext('claude');
    roots.push(context.root);
    const source = join(context.root, 'user-config');
    mkdirSync(source);
    writeFileSync(join(source, '.credentials.json'), '{"accessToken":"current-user-token"}');
    writeFileSync(join(source, 'settings.json'), '{"language":"Russian"}');
    writeFileSync(
      join(source, '.claude.json'),
      JSON.stringify({
        oauthAccount: { emailAddress: 'test@example.invalid' },
        mcpServers: { personal: { command: 'user-mcp' } },
        projects: { '/old-project': { mcpServers: { aip: { args: ['stale-token'] } } } },
      }),
    );
    context.environment = { CLAUDE_CONFIG_DIR: source };
    const runtime = createClaudeRuntime();
    const isolated = runtime.buildLaunch(context);
    expect(isolated.files.some((file) => file.path.endsWith('settings.json'))).toBe(false);
    const isolatedGlobal = JSON.parse(
      isolated.files.find((file) => file.path.endsWith('.claude.json'))!.content,
    );
    expect(isolatedGlobal.oauthAccount.emailAddress).toBe('test@example.invalid');
    expect(isolatedGlobal.mcpServers).toBeUndefined();
    expect(isolatedGlobal.projects).toBeUndefined();
    expect(
      isolated.files.find((file) => file.path.endsWith('.credentials.json'))?.content,
    ).toContain('current-user-token');
    writeFileSync(join(source, '.credentials.json'), '{"accessToken":"refreshed-user-token"}');
    const inherited = runtime.buildLaunch({
      ...context,
      claudeSettings: 'inherit',
      claudeMcp: 'inherit',
    });
    expect(
      inherited.files.find((file) => file.path.endsWith('.credentials.json'))?.content,
    ).toContain('refreshed-user-token');
    expect(inherited.files.find((file) => file.path.endsWith('settings.json'))?.content).toContain(
      'Russian',
    );
    expect(inherited.files.every((file) => !file.path.startsWith(source))).toBe(true);
    const global = inherited.files.find((file) => file.path.endsWith('.claude.json'))!.content;
    expect(global).toContain('personal');
    expect(global).not.toContain('stale-token');
    expect(global).not.toContain('/old-project');
    for (const file of inherited.files) {
      mkdirSync(dirname(file.path), { recursive: true });
      writeFileSync(file.path, file.content);
    }
    const home = inherited.env.CLAUDE_CONFIG_DIR!;
    rmSync(join(source, '.credentials.json'));
    rmSync(join(source, 'settings.json'));
    runtime.buildLaunch({ ...context, claudeSettings: 'inherit', resumeSession: 'stored-id' });
    expect(existsSync(join(home, '.credentials.json'))).toBe(false);
    expect(existsSync(join(home, 'settings.json'))).toBe(false);
    expect(readFileSync(join(source, '.claude.json'), 'utf8')).toContain('stale-token');
    writeFileSync(join(home, 'settings.json'), '{"stale":true}');
    writeFileSync(join(source, 'settings.json'), '{"source":true}');
    runtime.buildLaunch({ ...context, resumeSession: 'stored-id' });
    expect(existsSync(join(home, 'settings.json'))).toBe(false);
    expect(readFileSync(join(source, 'settings.json'), 'utf8')).toContain('source');
  });

  it('uses a separate OpenCode database without redirecting user credentials or configuration', () => {
    const context = conversationContext('opencode');
    roots.push(context.root);
    const runtime = createOpencodeRuntime();
    const first = runtime.buildLaunch(context);
    const path = first.env.OPENCODE_DB!;
    expect(path).toBe(join(context.conversationDirectory!, 'opencode.db'));
    expect(first.env.XDG_DATA_HOME).toBeUndefined();
    expect(runtime.canResume!(context.conversationDirectory!, 'stored-id')).toBe(false);
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE session (id TEXT PRIMARY KEY); INSERT INTO session VALUES ('stored-id')");
    expect(runtime.canResume!(context.conversationDirectory!, 'stored-id')).toBe(false);
    db.exec(`CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT);
      INSERT INTO message VALUES ('message-id', 'stored-id', '{"role":"user"}')`);
    expect(runtime.canResume!(context.conversationDirectory!, 'stored-id')).toBe(false);
    db.exec(`CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, data TEXT);
      INSERT INTO part VALUES ('part-id', 'message-id', 'stored-id', '{"type":"step-start"}')`);
    expect(runtime.canResume!(context.conversationDirectory!, 'stored-id')).toBe(false);
    db.prepare('UPDATE part SET data = ?').run(JSON.stringify({ type: 'text', text: 'Task' }));
    db.close();
    expect(runtime.canResume!(context.conversationDirectory!, 'foreign-id')).toBe(false);
    expect(runtime.canResume!(context.conversationDirectory!, 'stored-id')).toBe(true);
    const writer = new DatabaseSync(path);
    writer.exec(`INSERT INTO message VALUES ('assistant-id', 'stored-id', '{"role":"assistant"}');
      INSERT INTO part VALUES ('assistant-part', 'assistant-id', 'stored-id', '{"type":"text","text":"Completed handoff"}')`);
    checkpointHistory(runtime, context.conversationDirectory!, 'stored-id', 1);
    expect(preservedHistory(runtime, context.conversationDirectory!, 'stored-id', 1)).toBe(true);
    writer.exec(
      "DELETE FROM part WHERE id = 'assistant-part'; DELETE FROM message WHERE id = 'assistant-id'",
    );
    writer.close();
    expect(runtime.canResume!(context.conversationDirectory!, 'stored-id')).toBe(true);
    expect(preservedHistory(runtime, context.conversationDirectory!, 'stored-id', 1)).toBe(false);
    const resumed = runtime.buildLaunch({
      ...context,
      resumeSession: 'stored-id',
      workerCommand: ['aip', 'mcp', '--worker', 'fresh-token', '--socket', '/new-socket'],
    });
    expect(resumed.env.OPENCODE_DB).toBe(path);
    expect(resumed.args).toContain('stored-id');
    expect(resumed.files.find((file) => file.path.endsWith('opencode.json'))!.content).toContain(
      'fresh-token',
    );
    expect(
      resumed.files.find((file) => file.path.endsWith('opencode.json'))!.content,
    ).not.toContain('secret-token');
  });
});
