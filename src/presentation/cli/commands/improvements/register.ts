import type { Command } from 'commander';

import { repositoryArgument } from '../../../ipc/client/index.ts';
import { requestSchema } from '../../../ipc/contract/index.ts';
import { improvementValidationPaths } from '../../../ipc/contract/envelope.ts';
import { type Style } from '../../../format/index.ts';
import { bind, call } from '../../context.ts';
import { usage, type CliIo } from '../../io.ts';
import { registerImprovementDecisions } from './decisions.ts';

interface Options {
  global?: boolean;
  project?: string;
  pipeline?: string;
  stage?: string;
  reason?: string;
  limit?: string;
  offset?: string;
  expectedRevision?: string;
}

function scope(options: Options, cwd: string) {
  if (options.global && options.project !== undefined) {
    throw usage('--global cannot be combined with --project');
  }
  return options.global
    ? { scope: 'global' as const }
    : { scope: 'project' as const, repository: repositoryArgument(options.project ?? cwd, cwd) };
}

function patchArgument(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // The input may contain secrets; do not quote it in the error.
  }
  throw usage('patch must be a JSON object');
}

/** Operator-only reads and versioned settings writes; no execution or transition command. */
export function registerImprovements(program: Command, io: CliIo, style: Style): void {
  const { context, print, examples } = bind(io, style);
  const send = async (method: string, params: Record<string, unknown>) => {
    const parsed = requestSchema.safeParse({ method, params });
    if (!parsed.success)
      throw usage(`invalid improvement parameters: ${improvementValidationPaths(parsed.error)}`);
    print(JSON.stringify(await call(context(), parsed.data.method, parsed.data.params), null, 2));
  };
  const root = program.command('improvements').description('Improvement policy and saved state');
  registerImprovementDecisions(root, io.cwd, send, examples);
  const settings = root.command('settings').description('Read or update one policy source');
  settings
    .command('get')
    .option('--global', 'read the global source')
    .option('-p, --project <path>', 'project path or slug (default: current directory)')
    .option('--pipeline <id>', 'resolve policy for this pipeline')
    .addHelpText(
      'after',
      examples([
        'aip improvements settings get --global',
        'aip improvements settings get --project . --pipeline feature',
      ]),
    )
    .action(async (options: Options) =>
      send('improvement_settings_get', {
        ...scope(options, io.cwd),
        ...(options.pipeline === undefined ? {} : { pipeline: options.pipeline }),
      }),
    );
  settings
    .command('set')
    .argument('<patch>', 'JSON object of permitted policy fields')
    .option('--global', 'write only the global source')
    .option('-p, --project <path>', 'project path or slug (default: current directory)')
    .requiredOption('--expected-revision <revision>', 'revision from settings get')
    .addHelpText(
      'after',
      examples([
        'aip improvements settings set --project . --expected-revision REVISION \'{"mode":"off"}\'',
      ]),
    )
    .action(async (patch: string, options: Options) =>
      send('improvement_settings_set', {
        ...scope(options, io.cwd),
        patch: patchArgument(patch),
        expectedRevision: options.expectedRevision,
      }),
    );
  root
    .command('list')
    .option('-p, --project <path>', 'project path or slug (default: current directory)')
    .option('--pipeline <id>', 'filter by pipeline')
    .option('--stage <stage>', 'filter by stage')
    .option('--reason <code>', 'filter by reason code')
    .option('--limit <n>', 'page size, at most 100')
    .option('--offset <n>', 'page offset')
    .addHelpText('after', examples(['aip improvements list --project .']))
    .action(async (options: Options) =>
      send('improvement_list', {
        repository: repositoryArgument(options.project ?? io.cwd, io.cwd),
        ...(options.pipeline === undefined ? {} : { pipeline: options.pipeline }),
        ...(options.stage === undefined ? {} : { stage: options.stage }),
        ...(options.reason === undefined ? {} : { reason: options.reason }),
        ...(options.limit === undefined ? {} : { limit: Number(options.limit) }),
        ...(options.offset === undefined ? {} : { offset: Number(options.offset) }),
      }),
    );
  root
    .command('show <id>')
    .option('-p, --project <path>', 'project path or slug (default: current directory)')
    .addHelpText('after', examples(['aip improvements show IMPROVEMENT_ID --project .']))
    .action(async (id: string, options: Options) =>
      send('improvement_show', {
        repository: repositoryArgument(options.project ?? io.cwd, io.cwd),
        id,
      }),
    );
}
