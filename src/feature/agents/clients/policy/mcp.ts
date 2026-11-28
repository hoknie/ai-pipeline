import { workerToolNames, type LaunchContext } from '../../types/index.ts';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { ToolPolicy } from './decision.ts';

/** The worker server of one attempt and the servers of the specialist, by exact name. */
export interface AttemptServers {
  worker: string;
  command: string;
  args: string[];
  tools: string[];
  own: { name: string; command: string; args: string[]; env: Record<string, string> }[];
}

/** A unique name per attempt: a server of the user or of an earlier attempt never takes it. */
export function attemptServers(context: LaunchContext): AttemptServers {
  const worker = `aip-${context.sessionId}`;
  const [command = '', ...args] = context.workerCommand;
  return {
    worker,
    command,
    args,
    tools: workerToolNames({
      split: args.includes('--split'),
      queue: args.includes('--queue'),
      repair: args.includes('--repair'),
    }),
    own: Object.entries(context.specialist.mcp ?? {}).map(([name, server]) => ({
      name: `${worker}-${name}`,
      command: server.command,
      args: server.args,
      env: server.env,
    })),
  };
}

export function toolPolicy(context: LaunchContext, servers: AttemptServers): ToolPolicy {
  return {
    worktree: context.worktree,
    permissions: context.specialist.permissions,
    allowCommands: context.specialist.allowCommands,
    server: servers.worker,
    tools: servers.tools,
    servers: servers.own.map((server) => server.name),
    readDirectories: context.attachmentsDirectory ? [context.attachmentsDirectory] : [],
  };
}

/** The prompt line that names the server of this attempt. */
export function serverNote(servers: AttemptServers): string {
  return `Use only the current MCP server \`${servers.worker}\` for aip tools, including swarm_report. Do not use a worker from an earlier attempt.`;
}

/** The private folder of the conversation; a CLI without one must not start. */
export function conversationOf(context: LaunchContext, runtime: string): string {
  if (!context.conversationDirectory) {
    throw new Error(`${runtime}: the attempt has no private conversation state`);
  }
  return context.conversationDirectory;
}

/** Conservative preflight: a home or a sibling session is not the requested history. */
export function hasSessionHistory(directory: string, sessionId: string): boolean {
  return sessionHistoryFingerprint(directory, sessionId) !== null;
}

/** Hash the exact session's readable history, not merely its presence or message count. */
export function sessionHistoryFingerprint(directory: string, sessionId: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) return null;
  let remaining = 10_000;
  const histories: [string, string][] = [];
  const collect = (path: string): void => {
    if (historyMessages(path))
      histories.push([path.slice(directory.length), readFileSync(path, 'utf8')]);
  };
  const visit = (folder: string, depth: number): void => {
    if (depth > 8 || remaining <= 0) throw new Error('history scan limit');
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (--remaining < 0) throw new Error('history scan limit');
      if (entry.isSymbolicLink()) continue;
      const path = join(folder, entry.name);
      const exact =
        entry.name === sessionId ||
        entry.name === `${sessionId}.jsonl` ||
        entry.name === `${sessionId}.json` ||
        entry.name.endsWith(`-${sessionId}.jsonl`);
      if (exact && entry.isFile()) collect(path);
      if (exact && entry.isDirectory()) {
        for (const name of [
          'events.jsonl',
          'messages.jsonl',
          'messages.json',
          'api_conversation_history.json',
        ]) {
          const file = join(path, name);
          if (readdirSync(path).includes(name)) collect(file);
        }
      }
      if (entry.isDirectory()) visit(path, depth + 1);
    }
  };
  try {
    visit(directory, 0);
    return histories.length === 0
      ? null
      : createHash('sha256')
          .update(JSON.stringify(histories.sort(([a], [b]) => a.localeCompare(b))))
          .digest('hex');
  } catch {
    return null;
  }
}

function historyMessages(path: string): boolean {
  if (statSync(path).size > 16 * 1024 * 1024) return false;
  const text = readFileSync(path, 'utf8');
  const message = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.some(message);
    const record = value as Record<string, unknown>;
    if (
      ['user', 'assistant'].includes(String(record.role ?? record.type)) &&
      (hasContent(record.content) || hasContent(record.message))
    )
      return true;
    if (
      ['user.message', 'assistant.message'].includes(String(record.type)) &&
      hasContent(record.data)
    )
      return true;
    return message(record.payload) || message(record.messages);
  };
  try {
    return message(JSON.parse(text));
  } catch {
    return text.split('\n').some((line) => {
      try {
        return message(JSON.parse(line));
      } catch {
        return false;
      }
    });
  }
}

function hasContent(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.some(hasContent);
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return hasContent(record.text) || hasContent(record.content);
}
