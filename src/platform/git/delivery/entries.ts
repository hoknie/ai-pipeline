import { lstatSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';

import { runGit } from '../runner.ts';
import { LITERAL_PATHSPECS } from '../user-state.ts';

/** A path as Git records it: the object and the full mode, the executable bit included. */
export interface Entry {
  mode: string;
  oid: string;
}

export function sameEntry(left: Entry | null, right: Entry | null): boolean {
  if (left === null || right === null) return left === right;
  return left.mode === right.mode && left.oid === right.oid;
}

const TYPES = new Set(['blob', 'tree', 'commit', 'tag']);

/**
 * One record of `ls-files --stage` (`<mode> <oid> <stage>`) or of `ls-tree` (`<mode> <type>
 * <oid>`): the type of a tree record sits where a stage number sits in an index record.
 */
function parse(record: string): Entry | null {
  const [meta] = record.split('\t');
  if (!meta) return null;
  const fields = meta.trim().split(/\s+/);
  const typed = fields[1] !== undefined && TYPES.has(fields[1]);
  const mode = fields[0];
  const oid = typed ? fields[2] : fields[1];
  return mode && oid ? { mode, oid } : null;
}

/** The entry of `file` in the index, or null when the index does not track it. */
export async function indexEntry(
  repository: string,
  file: string,
  env: NodeJS.ProcessEnv = {},
): Promise<Entry | null> {
  const result = await runGit(repository, ['ls-files', '--stage', '-z', '--', file], {
    env: { ...LITERAL_PATHSPECS, ...env },
    allowFailure: true,
  });
  const record = result.stdout.split('\0').find(Boolean) ?? '';
  return record === '' ? null : parse(record);
}

/** The entry of `file` in a revision, or null when that revision does not have the path. */
export async function treeEntry(
  repository: string,
  revision: string,
  file: string,
): Promise<Entry | null> {
  const result = await runGit(repository, ['ls-tree', '-z', '--full-tree', revision, '--', file], {
    env: LITERAL_PATHSPECS,
    allowFailure: true,
  });
  if (result.code !== 0) return null;
  const record = result.stdout.split('\0').find(Boolean) ?? '';
  return record === '' ? null : parse(record);
}

/**
 * What the path holds on disk: a file or a symlink with its entry, nothing at all, or something a
 * delivery never writes over — a directory or a path it cannot read. Absence and a directory are
 * different states: a directory where a run deletes a file belongs to the user and must survive.
 */
export type WorkingState =
  | { kind: 'entry'; entry: Entry }
  | { kind: 'missing' }
  | { kind: 'other'; detail: string }
  | { kind: 'error'; detail: string };

/** The entry of a working path, or null when the path is absent. Conflicts are not absence. */
export function workingValue(state: WorkingState): Entry | null {
  return state.kind === 'entry' ? state.entry : null;
}

/** Whether the path is a directory, a special file or unreadable: the user's state, not a file. */
export function blockedWorkingState(state: WorkingState): boolean {
  return state.kind === 'other' || state.kind === 'error';
}

/** The working file as Git would record it, with the reason when it is not a readable file. */
export async function workingState(repository: string, file: string): Promise<WorkingState> {
  const path = join(repository, file);
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' };
    return { kind: 'error', detail: `${path}: ${String(error)}` };
  }
  let mode: string;
  if (stat.isSymbolicLink()) mode = '120000';
  else if (stat.isFile()) mode = stat.mode & 0o111 ? '100755' : '100644';
  else
    return {
      kind: 'other',
      detail: `${path}: ${stat.isDirectory() ? 'a directory' : 'not a regular file'}`,
    };
  const hashed = stat.isSymbolicLink()
    ? await hashLink(repository, path)
    : await runGit(repository, ['hash-object', '--', file], {
        env: LITERAL_PATHSPECS,
        allowFailure: true,
      });
  const oid = hashed.code === 0 ? hashed.stdout.trim() : '';
  if (oid === '') return { kind: 'error', detail: `${path}: ${hashed.stderr.trim()}` };
  return { kind: 'entry', entry: { mode, oid } };
}

/**
 * Git records a symbolic link as a blob of the text of the link, never the content of its target:
 * the target may be missing, and reading it would make a clean link look changed or unreadable.
 */
function hashLink(
  repository: string,
  path: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  let target: string;
  try {
    target = readlinkSync(path);
  } catch (error) {
    return Promise.resolve({ code: 1, stdout: '', stderr: String(error) });
  }
  return runGit(repository, ['hash-object', '--stdin'], {
    input: target,
    allowFailure: true,
  });
}

/** Entries of `files` in one revision, in the order of `files`. */
export async function revisionEntries(
  repository: string,
  revision: string,
  files: string[],
): Promise<(Entry | null)[]> {
  if (files.length === 0) return [];
  const result = await runGit(
    repository,
    ['ls-tree', '-z', '--full-tree', revision, '--', ...files],
    { env: LITERAL_PATHSPECS, allowFailure: true },
  );
  const byPath = new Map<string, Entry>();
  for (const record of result.stdout.split('\0')) {
    if (record === '') continue;
    const tab = record.indexOf('\t');
    const entry = parse(record);
    if (tab < 0 || entry === null) continue;
    byPath.set(record.slice(tab + 1), entry);
  }
  return files.map((file) => byPath.get(file) ?? null);
}

/** Entries of `files` in the index, in the order of `files`. */
export async function indexEntries(
  repository: string,
  files: string[],
  env: NodeJS.ProcessEnv = {},
): Promise<(Entry | null)[]> {
  const entries = await Promise.all(files.map((file) => indexEntry(repository, file, env)));
  return entries;
}
