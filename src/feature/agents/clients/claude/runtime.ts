import { join, resolve } from 'node:path';
import { CLAUDE_RESERVED_KEYS } from '../../types/overlay.ts';
import { hasSessionHistory, sessionHistoryFingerprint } from '../policy/index.ts';
import { existsSync, readFileSync, rmSync } from 'node:fs';

import {
  PROTECTED_GIT_COMMANDS,
  systemPrompt,
  userMessage,
  type Launch,
  type LaunchContext,
  type OneShotRequest,
  type Runtime,
  type RuntimeExtra,
} from '../../types/index.ts';

import { CLAUDE_MODELS } from './models.ts';
import { createClaudeParser } from './parser.ts';
import {
  claudePermissionArgs,
  claudeTools,
  ownMcpServers,
  PROJECT_SETTINGS,
} from './permissions.ts';
import { claudeTranscript } from './transcript.ts';

const CLAUDE_BUILTIN_TOOLS = [
  'Task',
  'TodoWrite',
  'WebFetch',
  'WebSearch',
  'BashOutput',
  'KillShell',
  'NotebookEdit',
  'Read',
  'Grep',
  'Glob',
  'Edit',
  'MultiEdit',
  'Write',
  'Bash',
];

function oneShot(executable: string, extra: RuntimeExtra, request: OneShotRequest): Launch {
  const mcpConfigPath = join(request.directory, 'mcp.json');
  return {
    command: executable,
    args: [
      ...extra.args,
      '-p',
      request.prompt,
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      request.model,
      '--no-session-persistence',
      ...PROJECT_SETTINGS,
      '--tools',
      '',
      '--mcp-config',
      mcpConfigPath,
      '--strict-mcp-config',
    ],
    env: { ...extra.env },
    files: [{ path: mcpConfigPath, content: JSON.stringify({ mcpServers: {} }) }],
    sessionId: null,
  };
}

/** The arguments that tell Claude Code which session, model, tools and settings to use. */
function launchOptions(context: LaunchContext, mcpConfigPath: string): string[] {
  const session = context.resumeSession
    ? ['--resume', context.resumeSession]
    : ['--session-id', context.sessionId];
  const model = context.specialist.model ? ['--model', context.specialist.model] : [];
  const disallowed = (
    context.specialist.permissions === 'full' ? ['git push'] : PROTECTED_GIT_COMMANDS
  ).map((command) => `Bash(${command}:*)`);
  return [
    ...session,
    ...model,
    ...(!context.attachmentsDirectory ? [] : ['--add-dir', context.attachmentsDirectory]),
    ...(!context.skillsDirectory ? [] : ['--add-dir', context.skillsDirectory]),
    '--append-system-prompt',
    systemPrompt(context.specialist, context.input, context.lessonsSkill),
    '--tools',
    claudeTools(context).join(','),
    '--mcp-config',
    mcpConfigPath,
    ...(context.claudeMcp === 'isolated' ? ['--strict-mcp-config'] : []),
    ...(context.boundedUnit
      ? ['--setting-sources', '']
      : context.claudeSettings === 'isolated'
        ? PROJECT_SETTINGS
        : []),
    ...claudePermissionArgs(context),
    '--disallowedTools',
    ...disallowed,
  ];
}

function launch(executable: string, extra: RuntimeExtra, context: LaunchContext): Launch {
  const mcpConfigPath = join(context.attemptDirectory, 'mcp.json');
  const settingsPath = join(context.attemptDirectory, 'claude-settings.json');
  const settings = { ...context.overrides?.claude };
  for (const key of CLAUDE_RESERVED_KEYS) delete settings[key];
  const hasSettings = Object.keys(settings).length > 0;
  const [workerCommand, ...workerArgs] = context.workerCommand;
  const mcpConfig = {
    mcpServers: {
      ...ownMcpServers(context),
      aip: { type: 'stdio', command: workerCommand, args: workerArgs },
    },
  };
  return {
    command: executable,
    args: [
      ...extra.args,
      '-p',
      userMessage(context.input, context.attachmentsDirectory),
      '--output-format',
      'stream-json',
      '--verbose',
      ...launchOptions(context, mcpConfigPath),
      ...(hasSettings ? ['--settings', settingsPath] : []),
    ],
    // The report tool is loaded at once instead of through a tool search.
    env: {
      ...extra.env,
      ENABLE_TOOL_SEARCH: 'false',
      ...(context.conversationDirectory
        ? { CLAUDE_CONFIG_DIR: join(context.conversationDirectory, 'claude-home') }
        : {}),
    },
    files: [
      { path: mcpConfigPath, content: JSON.stringify(mcpConfig, null, 2) },
      ...privateFiles(context, extra),
      ...(hasSettings ? [{ path: settingsPath, content: JSON.stringify(settings, null, 2) }] : []),
    ],
    sessionId: context.resumeSession ?? context.sessionId,
  };
}

/** Refresh user-owned login/settings from their source, never from a previous attempt's MCP home. */
function privateFiles(context: LaunchContext, extra: RuntimeExtra): Launch['files'] {
  if (!context.conversationDirectory) return [];
  const home = join(context.conversationDirectory, 'claude-home');
  const environment = { ...context.environment, ...extra.env };
  const source =
    environment.CLAUDE_CONFIG_DIR ?? (environment.HOME ? join(environment.HOME, '.claude') : null);
  const names = ['.credentials.json', 'settings.json'];
  return [
    { path: join(home, '.aip-generation'), content: String(context.generation) },
    ...privateGlobalConfig(context, home, environment),
    ...names.flatMap((name) => {
      if (
        source &&
        (name !== 'settings.json' || context.claudeSettings === 'inherit') &&
        existsSync(join(source, name))
      )
        return [{ path: join(home, name), content: readFileSync(join(source, name), 'utf8') }];
      if (!source || resolve(source) !== resolve(home)) rmSync(join(home, name), { force: true });
      return [];
    }),
  ];
}

/** Global account/preferences and user MCP are distinct from settings.json and session history. */
function privateGlobalConfig(
  context: LaunchContext,
  home: string,
  environment: Record<string, string | undefined>,
): Launch['files'] {
  const path = environment.CLAUDE_CONFIG_DIR
    ? join(environment.CLAUDE_CONFIG_DIR, '.claude.json')
    : environment.HOME
      ? join(environment.HOME, '.claude.json')
      : null;
  let original: Record<string, unknown> = {};
  if (path && existsSync(path)) original = JSON.parse(readFileSync(path, 'utf8'));
  // No project's cached session, prior worker server, or trust history crosses into this generation.
  const { projects: _projects, mcpServers, ...preferences } = original;
  return [
    {
      path: join(home, '.claude.json'),
      content: JSON.stringify({
        ...preferences,
        ...(context.claudeMcp === 'inherit' && mcpServers ? { mcpServers } : {}),
      }),
    },
  ];
}

export function createClaudeRuntime(
  executable = 'claude',
  extra: RuntimeExtra = { args: [], env: {} },
): Runtime {
  return {
    name: 'claude',
    executable,
    canResume: (directory, id) => hasSessionHistory(join(directory, 'claude-home', 'projects'), id),
    historyFingerprint: (directory, id) =>
      sessionHistoryFingerprint(join(directory, 'claude-home', 'projects'), id),
    buildOneShot: (request) => oneShot(executable, extra, request),
    buildLaunch: (context) => launch(executable, extra, context),
    transcript: claudeTranscript,
    createParser: createClaudeParser,
    builtinTools: [...CLAUDE_BUILTIN_TOOLS],
    loadsExtraSkills: true,
    listModels: () => Promise.resolve({ models: [...CLAUDE_MODELS], error: null }),
    skillDirectories(worktree: string, home: string): string[] {
      return [
        join(worktree, '.claude', 'skills'),
        join(home, '.claude', 'skills'),
        join(worktree, '.claude', 'commands'),
        join(home, '.claude', 'commands'),
      ];
    },
  };
}
