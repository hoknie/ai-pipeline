import { cachePlugin } from './cache.ts';
import { join } from 'node:path';
import { overlay } from '../../types/overlay.ts';
import { userServerNames } from './user-servers.ts';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

import {
  PROTECTED_GIT_COMMANDS,
  workerToolNames,
  systemPrompt,
  userMessage,
  type Launch,
  type LaunchContext,
  type OneShotRequest,
  type Runtime,
  type RuntimeExtra,
} from '../../types/index.ts';

import { listOpencodeModels } from './models.ts';
import { createOpencodeParser } from './parser.ts';
import { opencodeTranscript } from './transcript.ts';

type Rule = 'allow' | 'deny' | 'ask';

export function opencodePermission(
  context: LaunchContext,
): Record<string, Rule | Record<string, Rule>> {
  const allowed = specialistPermission(context);
  const rules = context.boundedUnit
    ? {
        '*': 'deny' as Rule,
        read: 'allow' as Rule,
        glob: 'allow' as Rule,
        grep: 'allow' as Rule,
        ...allowed,
        webfetch: 'deny' as Rule,
        ...Object.fromEntries(
          workerToolNames({ split: false, queue: false, repair: false }).map((name) => [
            `aip_${name}`,
            'allow' as Rule,
          ]),
        ),
      }
    : allowed;
  // The attachments folder is outside the worktree: reading it is allowed at any level.
  return !context.attachmentsDirectory
    ? rules
    : { ...rules, external_directory: { [`${context.attachmentsDirectory}/**`]: 'allow' } };
}

function specialistPermission(context: LaunchContext): Record<string, Rule | Record<string, Rule>> {
  const { permissions, allowCommands } = context.specialist;
  const checks: Record<string, Rule> = context.input.workerCheckGuidance
    ? {
        'npm run check*': 'deny',
        'npm test*': 'deny',
        'npm run test*': 'deny',
        'just check*': 'deny',
        'just test*': 'deny',
      }
    : {};
  const protectedRules = Object.fromEntries(
    PROTECTED_GIT_COMMANDS.map((command) => [`${command}*`, 'deny' as Rule]),
  );
  if (permissions === 'read') return { edit: 'deny', bash: 'deny', webfetch: 'allow' };
  if (permissions === 'edit') {
    return {
      edit: 'allow',
      bash: {
        '*': 'deny',
        ...Object.fromEntries(allowCommands.map((pattern) => [pattern, 'allow' as Rule])),
        ...protectedRules,
        ...checks,
      },
      webfetch: 'allow',
    };
  }
  return {
    edit: 'allow',
    bash: { '*': 'allow', 'git push*': 'deny', ...checks },
    webfetch: 'allow',
  };
}

export function opencodeAgentName(slug: string): string {
  return `aip-${slug}`;
}

/**
 * `-m provider/model#variant`: OpenCode 2 has no `--variant` flag and names a variant only
 * together with a model, so a variant without a model is not passed (the configuration rejects it).
 */
function modelArgs(model: string | null | undefined, variant: string | undefined): string[] {
  if (!model) return [];
  return ['-m', variant ? `${model}#${variant}` : model];
}

/**
 * The launches run with `--standalone`: the background service of OpenCode 2 ignores
 * `OPENCODE_CONFIG` of the caller, so the generated agent and the worker MCP server would be
 * missing. The process runs in the worktree; OpenCode 2 takes it as the project directory.
 */
function oneShot(executable: string, extra: RuntimeExtra, request: OneShotRequest): Launch {
  const configPath = join(request.directory, 'opencode.json');
  const agent = 'aip-oneshot';
  const config = {
    $schema: 'https://opencode.ai/config.json',
    agent: {
      [agent]: {
        description: 'aip one-shot question without tools',
        mode: 'primary',
        permission: { edit: 'deny', bash: 'deny', webfetch: 'deny' },
      },
    },
  };
  const cache = cachePlugin(request.directory, request.model, config, extra.env.AIP_OPENCODE_CACHE);
  return {
    command: executable,
    args: [
      ...extra.args,
      'run',
      '--standalone',
      '--format',
      'json',
      '--agent',
      agent,
      '-m',
      request.model,
      request.prompt,
    ],
    env: { ...extra.env, OPENCODE_CONFIG: configPath },
    files: [{ path: configPath, content: JSON.stringify(config, null, 2) }, ...cache],
    sessionId: null,
  };
}

function attemptMcp(context: LaunchContext) {
  return {
    ...Object.fromEntries(
      Object.entries(context.specialist.mcp ?? {}).map(([name, server]) => [
        name,
        {
          type: 'local',
          command: [server.command, ...server.args],
          environment: server.env,
          enabled: true,
        },
      ]),
    ),
    aip: { type: 'local', command: context.workerCommand, enabled: true },
  };
}

function launch(executable: string, extra: RuntimeExtra, context: LaunchContext): Launch {
  const configPath = join(context.attemptDirectory, 'opencode.json');
  const agent = opencodeAgentName(context.specialist.slug);
  const config = {
    $schema: 'https://opencode.ai/config.json',
    mcp: attemptMcp(context),
    agent: {
      [agent]: {
        description: `aip specialist ${context.specialist.name}`,
        mode: 'primary',
        prompt: systemPrompt(context.specialist, context.input),
        permission: opencodePermission(context),
        ...(context.specialist.reasoningEffort
          ? { options: { reasoningEffort: context.specialist.reasoningEffort } }
          : {}),
      },
    },
  };
  const owned = [['agent', agent], ...Object.keys(config.mcp).map((name) => ['mcp', name])];
  const merged = overlay(context.overrides?.opencode ?? {}, config, owned);
  const cache = cachePlugin(
    context.attemptDirectory,
    context.specialist.model,
    merged,
    extra.env.AIP_OPENCODE_CACHE ?? context.environment?.AIP_OPENCODE_CACHE,
  );
  const isolated = context.opencodeMcp === 'isolated';
  const disabled = isolated
    ? Object.fromEntries(
        userServerNames(context.worktree, { ...context.environment, ...extra.env })
          .filter((name) => !Object.hasOwn(config.mcp, name))
          .map((name) => [name, { enabled: false }]),
      )
    : {};
  return {
    command: executable,
    args: [
      ...extra.args,
      'run',
      '--standalone',
      '--format',
      'json',
      '--agent',
      agent,
      ...modelArgs(context.specialist.model, context.specialist.variant),
      ...(context.resumeSession ? ['-s', context.resumeSession] : []),
      ...(context.specialist.permissions === 'full' ? ['--auto'] : []),
      userMessage(context.input, context.attachmentsDirectory),
    ],
    env: {
      ...extra.env,
      OPENCODE_CONFIG: configPath,
      ...(context.conversationDirectory
        ? { OPENCODE_DB: join(context.conversationDirectory, 'opencode.db') }
        : {}),
      ...(isolated ? { OPENCODE_CONFIG_CONTENT: JSON.stringify({ mcp: disabled }) } : {}),
    },
    files: [
      { path: configPath, content: JSON.stringify(merged, null, 2) },
      ...cache,
      ...(context.conversationDirectory
        ? [
            {
              path: join(context.conversationDirectory, '.aip-generation'),
              content: String(context.generation),
            },
          ]
        : []),
    ],
    sessionId: context.resumeSession,
  };
}

export function createOpencodeRuntime(
  executable = 'opencode',
  extra: RuntimeExtra = { args: [], env: {} },
): Runtime {
  return {
    name: 'opencode',
    executable,
    canResume: hasOpencodeSession,
    historyFingerprint: opencodeHistoryFingerprint,
    builtinTools: [],
    listModels: (directory, run) => listOpencodeModels(executable, extra, directory, run),
    buildOneShot: (request) => oneShot(executable, extra, request),
    buildLaunch: (context) => launch(executable, extra, context),
    transcript: opencodeTranscript,
    createParser: createOpencodeParser,
    loadsExtraSkills: false,
    skillDirectories(worktree: string, home: string): string[] {
      return [
        join(home, '.config', 'opencode', 'skills'),
        join(worktree, '.opencode', 'skills'),
        join(home, '.config', 'opencode', 'command'),
        join(worktree, '.opencode', 'command'),
      ];
    },
  };
}

/** Read only the private database; an absent or unknown schema is not proof of an exact resume. */
function hasOpencodeSession(directory: string, id: string): boolean {
  return opencodeHistoryFingerprint(directory, id) !== null;
}

/** Hash logical rows rather than SQLite/WAL bytes, which change during harmless checkpoints. */
function opencodeHistoryFingerprint(directory: string, id: string): string | null {
  const path = join(directory, 'opencode.db');
  if (!existsSync(path)) return null;
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(path, { readOnly: true });
    // Real v2 sessions can coexist with legacy tables in the same private database.
    if (
      database
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_v2'")
        .get() &&
      database.prepare('SELECT 1 FROM session_v2 WHERE id = ?').get(id)
    ) {
      return v2Fingerprint(database, id);
    }
    const found =
      database
        .prepare(
          `SELECT message.id FROM message JOIN session ON session.id = message.session_id
           JOIN part ON part.message_id = message.id AND part.session_id = session.id
           WHERE session.id = ?
             AND json_extract(message.data, '$.role') IN ('user', 'assistant')
             AND json_extract(part.data, '$.type') = 'text'
             AND length(json_extract(part.data, '$.text')) > 0 LIMIT 1`,
        )
        .get(id) !== undefined;
    if (!found) return null;
    const messages = database
      .prepare('SELECT id, data FROM message WHERE session_id = ? ORDER BY id')
      .all(id);
    const parts = database
      .prepare('SELECT id, message_id, data FROM part WHERE session_id = ? ORDER BY id')
      .all(id);
    return createHash('sha256').update(JSON.stringify({ messages, parts })).digest('hex');
  } catch {
    return null;
  } finally {
    database?.close();
  }
}

function v2Fingerprint(db: DatabaseSync, id: string): string | null {
  const prompt = db
    .prepare(
      `SELECT 1 FROM session_message WHERE session_id = ? AND type = 'user'
       AND json_type(data, '$.text') = 'text' AND length(trim(json_extract(data, '$.text'))) > 0`,
    )
    .get(id);
  if (!prompt) return null;
  const hash = createHash('sha256').update('opencode-v2');
  for (const row of db
    .prepare(
      'SELECT id, seq, type, data FROM session_message WHERE session_id = ? ORDER BY seq, id',
    )
    .iterate(id))
    hash.update(JSON.stringify(row));
  // Finalized content lives inline. The parts table can legitimately be empty.
  for (const row of db
    .prepare(
      'SELECT message_id, ordinal, type, call_id, data FROM session_part WHERE session_id = ? ORDER BY message_id, ordinal',
    )
    .iterate(id))
    hash.update(JSON.stringify(row));
  return hash.digest('hex');
}
