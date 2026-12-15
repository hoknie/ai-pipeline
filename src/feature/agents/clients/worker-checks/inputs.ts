import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Compare the whole group to its original base, including earlier step commits, staged
// changes, deletions and new files. A commit alone does not invalidate a result.
export function snapshot(root: string, base: string): string {
  function git(...args: string[]) {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
      timeout: 3000,
    })
      .split('\0')
      .filter(Boolean);
  }
  const paths = new Set([
    ...git('diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', base, '--'),
    ...git('ls-files', '--others', '--exclude-standard', '-z'),
  ]);
  if (paths.size > 5000) throw new Error('Too many changed files for a targeted check');
  const hash = createHash('sha256').update(base);
  let remaining = 64 * 1024 * 1024;
  for (const path of [...paths].sort()) {
    if (/(^|\/)(tasks|checkpoint)\.md$/.test(path) || path.startsWith('.aip/')) continue;
    if (path.includes('\ufffd')) throw new Error('Unsupported input name');
    const file = join(root, path);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    hash.update(path).update('\0');
    if (!stat) {
      hash.update('deleted\0');
      continue;
    }
    if (
      !stat.isFile() ||
      (remaining -= stat.size) < 0 ||
      realpathSync(dirname(file)) !== dirname(file)
    )
      throw new Error('Unsupported or oversized input for targeted checks');
    hash
      .update(String(stat.mode))
      .update('\0')
      .update(createHash('sha256').update(readFileSync(file)).digest());
  }
  return hash.digest('hex');
}
