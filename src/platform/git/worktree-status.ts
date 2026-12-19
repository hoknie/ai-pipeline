import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { runGitBuffer } from './runner.ts';

interface WorktreeChanges {
  total: number;
  staged: number;
  unstaged: number;
  untracked: number;
}

const readOptions = {
  timeoutMs: 3_000,
  maxBuffer: 1024 * 1024,
  rejectStderr: true,
  env: {
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
    GIT_DIR: undefined,
    GIT_COMMON_DIR: undefined,
    GIT_WORK_TREE: undefined,
    GIT_INDEX_FILE: undefined,
    GIT_OBJECT_DIRECTORY: undefined,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
  },
};

async function gitPath(cwd: string, ...args: string[]): Promise<string> {
  const output = (await runGitBuffer(cwd, ['rev-parse', ...args], readOptions)).toString('utf8');
  return realpath(resolve(cwd, output.replace(/\n$/, '')));
}

async function linkedAdmin(repository: string, tree: string): Promise<string | null> {
  if (!(await lstat(tree)).isDirectory() || !(await lstat(join(tree, '.git'))).isFile())
    return null;
  const [common, admin] = await Promise.all([
    gitPath(repository, '--git-common-dir'),
    gitPath(tree, '--absolute-git-dir'),
  ]);
  if (dirname(admin) !== join(common, 'worktrees')) return null;
  // A copied/repointed .git file must not let us read another group's index.
  const expected = join(await realpath(dirname(tree)), basename(tree), '.git');
  // Read the bounded Git administrative backpointer without following a Git path from the worktree.
  const link = await readBacklink(join(admin, 'gitdir'));
  return link && (await realpath(resolve(admin, link))) === expected ? admin : null;
}

async function readBacklink(path: string): Promise<string | null> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (!(await file.stat()).isFile()) return null;
    const bytes = Buffer.alloc(8192);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    return bytesRead < bytes.length
      ? bytes.toString('utf8', 0, bytesRead).replace(/\n$/, '')
      : null;
  } finally {
    await file.close();
  }
}

function summarize(raw: Buffer): WorktreeChanges | null {
  // Latin-1 preserves the identity of non-UTF-8 file names. Names never leave this function.
  const records = raw.toString('latin1').split('\0');
  if (records.pop() !== '') return null;
  const paths = new Map<string, number>();
  for (const record of records) {
    const xy = record.slice(0, 2);
    if (record[2] !== ' ' || record.length < 4) return null;
    // Conflicts and unsupported statuses cannot be reported as clean (or assigned to a layer).
    if (xy === 'DD') return null;
    const bits =
      xy === '??'
        ? 4
        : /^[ MTAD][ MTD]$/.test(xy) && xy !== '  '
          ? Number(xy[0] !== ' ') | (Number(xy[1] !== ' ') << 1)
          : 0;
    if (bits === 0) return null;
    const path = record.slice(3);
    paths.set(path, (paths.get(path) ?? 0) | bits);
  }
  const result = { total: paths.size, staged: 0, unstaged: 0, untracked: 0 };
  for (const bits of paths.values()) {
    if (bits & 1) result.staged += 1;
    if (bits & 2) result.unstaged += 1;
    if (bits & 4) result.untracked += 1;
  }
  return result;
}

/** Counts only, from one non-mutating status sample of the registered linked worktree. */
export async function worktreeChanges(
  repository: string,
  tree: string,
): Promise<WorktreeChanges | null> {
  try {
    const admin = await linkedAdmin(repository, tree);
    if (admin === null) return null;
    const index = join(admin, 'index');
    if (!(await lstat(index)).isFile()) return null;
    const target = [`--git-dir=${admin}`, `--work-tree=${tree}`];
    const options = {
      ...readOptions,
      env: { ...readOptions.env, GIT_INDEX_FILE: index },
    };
    const config = await runGitBuffer(
      tree,
      [...target, 'config', '--null', '--name-only', '--list'],
      options,
    );
    // Status can run a clean/process filter for racy tracked files; do not run configured programs.
    if (
      config
        .toString()
        .split('\0')
        .some((key) => /^filter\..+\.(clean|process)$/i.test(key))
    )
      return null;
    const raw = await runGitBuffer(
      tree,
      [
        ...target,
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.untrackedCache=false',
        'status',
        '--porcelain=v1',
        '-z',
        '--no-renames',
        '--untracked-files=all',
        '--ignore-submodules=dirty',
      ],
      options,
    );
    return summarize(raw);
  } catch {
    // Missing/replaced trees, warnings, failures, limits: never return a false clean result.
    return null;
  }
}
