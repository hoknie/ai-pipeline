import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { Attempt, Group, RunState } from '../../feature/runs/types/index.ts';
import type { VerificationInputOptions } from '../../feature/runs/types/index.ts';
import type { VerificationPolicyV1 } from '../../feature/swarm-config/types/index.ts';
import { worktreePath, authorizeCheck } from '../../feature/runs/services/index.ts';
import { captureVerificationSnapshot } from '../../platform/git/verification/snapshot.ts';
import type { GitVerificationSnapshot } from '../../platform/git/verification/snapshot.ts';
import { rejected } from '../../platform/errors/index.ts';

export const syntaxSourceLimit = 256 * 1024;

export interface SyntaxPreparationControl {
  signal: AbortSignal;
  deadline: number;
}

export function checkSyntaxPreparation(control: SyntaxPreparationControl) {
  control.signal.throwIfAborted();
  if (Date.now() >= control.deadline)
    throw rejected('managed syntax preparation deadline exceeded');
}

export async function syntaxKey(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'syntax-key');
  try {
    const file = await open(path, 'wx', 0o600);
    try {
      await file.writeFile(randomBytes(32));
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const bytes = await readFile(path);
  if (bytes.length !== 32) throw rejected('managed syntax key is unavailable');
  // Algorithm identity alone cannot distinguish a replacement key after state loss.
  const identity = createHash('sha256').update(bytes).digest('hex');
  return { version: `module-syntax-v1:${identity}`, bytes };
}

async function sourceBytes(path: string, control: SyntaxPreparationControl): Promise<Buffer> {
  // Opening a FIFO read-only blocks before fstat can reject it. O_NONBLOCK also
  // closes that race when a regular pathname is replaced between realpath/open.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const bytes = Buffer.alloc(syntaxSourceLimit + 1);
  try {
    checkSyntaxPreparation(control);
    const stat = await file.stat();
    checkSyntaxPreparation(control);
    if (!stat.isFile() || stat.size > syntaxSourceLimit) throw new Error('unsupported source');
    let size = 0;
    while (size < bytes.length) {
      const read = await file.read(bytes, size, bytes.length - size, null);
      checkSyntaxPreparation(control);
      if (!read.bytesRead) break;
      size += read.bytesRead;
    }
    if (size > syntaxSourceLimit) throw new Error('source too large');
    return bytes.subarray(0, size);
  } catch (error) {
    bytes.fill(0);
    throw error;
  } finally {
    await file.close();
  }
}

export function syntaxDefinition(
  definition: Pick<VerificationPolicyV1['checks'][number], 'argv' | 'cwd' | 'command'>,
): boolean {
  const [executable, flag, path] = definition.argv;
  return (
    definition.argv.length === 3 &&
    executable === 'aip-module-syntax' &&
    flag === '--parse' &&
    typeof path === 'string' &&
    /^[a-zA-Z0-9_./-]+\.mjs$/.test(path) &&
    !isAbsolute(path) &&
    !path.startsWith('-') &&
    !path.split('/').includes('..') &&
    definition.cwd === '.' &&
    definition.command === definition.argv.join(' ')
  );
}

/** The same authenticated invocation fields are used for admission and durable comparison. */
export function syntaxInputOptions(
  worktree: string,
  argv: string[],
  checkCatalogRevision: string,
  planRevision: string,
  key: Awaited<ReturnType<typeof syntaxKey>>,
  snapshotWitness: GitVerificationSnapshot,
  run: RunState['run'],
): VerificationInputOptions {
  return {
    worktree,
    argv: [...argv],
    cwd: '.',
    invocationApproved: true,
    environment: {},
    configuration: {
      backend: 'module-syntax-v1',
      parser: 'vm.SourceTextModule',
      effectiveConfig: createHash('sha256')
        .update(
          JSON.stringify([
            run.provider,
            run.config.specialists,
            run.config.chains,
            run.config.runtimes,
            run.config.providers,
            run.config.claude,
          ]),
        )
        .digest('hex'),
    },
    checkCatalogRevision,
    planRevision,
    toolchain: {
      schemaVersion: 1,
      resolvedExecutable: process.execPath,
      version: process.version,
      digest: `node-${process.version}`,
    },
    dependenciesComplete: true,
    externalInputs: {},
    provenIgnoredOutputs: [],
    isolation: 'snapshot',
    key,
    snapshotWitness,
  };
}

function trackedSyntaxWitness(captured: GitVerificationSnapshot, name: string, digest: string) {
  // Stable identity deduplicates captures without persisting the memory-only witness.
  const witness = Object.freeze({
    ...captured,
    id: createHash('sha256')
      .update(JSON.stringify([captured.facts, captured.submittedPaths]))
      .digest('hex'),
  });
  const file = witness.facts.find((value) => {
    const fact = value as unknown[];
    return fact[0] === 'file' && fact[1] === name && fact[3] === digest;
  });
  const index = witness.facts.find((value) => {
    const fact = value as unknown[];
    return fact[0] === 'git' && fact[1] === 2;
  }) as unknown[] | undefined;
  const entries = Buffer.from(String(index?.[2] ?? ''), 'base64')
    .toString('utf8')
    .split('\0');
  if (
    !file ||
    !entries.some(
      (entry) => /^100(644|755) /.test(entry) && entry.slice(entry.indexOf('\t') + 1) === name,
    )
  )
    throw new Error('source is not a regular tracked file');
  return witness;
}

export async function captureSyntaxInputs(
  key: Promise<Awaited<ReturnType<typeof syntaxKey>>>,
  state: RunState,
  group: Group,
  attempt: Attempt,
  definition: VerificationPolicyV1['checks'][number],
  control: SyntaxPreparationControl,
): Promise<{ options: VerificationInputOptions; source: Buffer }> {
  if (!syntaxDefinition(definition))
    throw rejected(
      'managed verification capability gap: only literal aip-module-syntax --parse <tracked .mjs> in cwd . is supported; node --check CLI evidence is unavailable',
    );
  authorizeCheck(state, group, attempt, definition.id);
  let source: Buffer | undefined;
  try {
    checkSyntaxPreparation(control);
    const authenticationKey = await key;
    checkSyntaxPreparation(control);
    const worktree = await realpath(worktreePath(state, group));
    checkSyntaxPreparation(control);
    const path = resolve(worktree, definition.argv[2]!);
    if ((await realpath(path)) !== path) throw new Error('symlink source');
    checkSyntaxPreparation(control);
    const name = relative(worktree, path).split('\\').join('/');
    source = await sourceBytes(path, control);
    const digest = createHash('sha256').update(source).digest('hex');
    const captured = await captureVerificationSnapshot(
      worktree,
      [],
      state.run.config.workspace.include,
      () => checkSyntaxPreparation(control),
    );
    checkSyntaxPreparation(control);
    authorizeCheck(state, group, attempt, definition.id);
    const snapshotWitness = trackedSyntaxWitness(captured, name, digest);
    return {
      source,
      options: syntaxInputOptions(
        worktree,
        definition.argv,
        attempt.input.review!.verification!.revision,
        JSON.stringify(attempt.input.review!.revision),
        authenticationKey,
        snapshotWitness,
        state.run,
      ),
    };
  } catch {
    source?.fill(0);
    throw rejected(
      'managed verification capability gap: bounded tracked module snapshot is unavailable',
    );
  }
}
