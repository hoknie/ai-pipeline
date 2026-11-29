import { runGit, runGitBuffer } from './runner.ts';

export interface FileStat {
  path: string;
  /** Added lines; null for a binary file. */
  added: number | null;
  removed: number | null;
  /** Old path of a renamed file. */
  previousPath?: string;
}

export interface DiffStat {
  files: FileStat[];
  added: number;
  removed: number;
}

function lines(text: string): string[] {
  return text === '' ? [] : text.split('\n');
}

/** Changed files between two commits with added and removed lines (`git diff --numstat`). */
export async function diffStat(repository: string, from: string, to: string): Promise<DiffStat> {
  const output = (await runGit(repository, ['diff', '--numstat', '-z', '-M', from, to])).stdout;
  const parts = output.split('\0');
  const files: FileStat[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const head = parts[index] ?? '';
    if (head === '') continue;
    const [added = '-', removed = '-', path = ''] = head.split('\t');
    // A rename prints an empty path followed by the old and the new path.
    let name = path;
    let previousPath: string | undefined;
    if (path === '') {
      previousPath = parts[index + 1] ?? '';
      name = parts[index + 2] ?? '';
      index += 2;
    }
    files.push({
      path: name,
      added: added === '-' ? null : Number(added),
      removed: removed === '-' ? null : Number(removed),
      ...(previousPath ? { previousPath } : {}),
    });
  }
  files.sort((left, right) => left.path.localeCompare(right.path, 'en'));
  return {
    files,
    added: files.reduce((sum, file) => sum + (file.added ?? 0), 0),
    removed: files.reduce((sum, file) => sum + (file.removed ?? 0), 0),
  };
}

export interface FileDiffResult {
  /** Lines of the diff after the `diff --git`, `index`, `---` and `+++` headers. */
  lines: string[];
  totalLines: number;
  truncated: boolean;
}

/** Diff of the given paths (a renamed file needs both) with `context` lines around each change. */
export async function fileDiff(
  repository: string,
  from: string,
  to: string,
  paths: string[],
  options: { context: number; maxLines: number },
): Promise<FileDiffResult> {
  const output = (
    await runGit(repository, [
      'diff',
      `-U${options.context}`,
      '-M',
      '--no-color',
      from,
      to,
      '--',
      ...paths,
    ])
  ).stdout;
  const all = lines(output.replace(/\n$/, ''));
  const start = all.findIndex((line) => line.startsWith('@@'));
  const body = start < 0 ? [] : all.slice(start);
  return {
    lines: body.slice(0, options.maxLines),
    totalLines: body.length,
    truncated: body.length > options.maxLines,
  };
}

/** Patch of `from..to` for `git apply`, binary files included, as raw bytes. */
export async function rangePatch(repository: string, from: string, to: string): Promise<Buffer> {
  return runGitBuffer(repository, ['diff', '--binary', '-M', from, to]);
}
