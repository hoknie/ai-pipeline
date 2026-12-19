import { execFileSync } from 'node:child_process';
import { z } from 'zod';

const relative = z
  .string()
  .max(512)
  .regex(/^[\w][\w./-]*$/)
  .refine((p) => !p.split('/').includes('..'));
const rules = z.object({
  aip: z.object({
    regressionTests: z
      .array(
        z.object({
          when: relative,
          test: relative.refine((p) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p)),
        }),
      )
      .max(64),
  }),
});

/** Never execute commands from a report. Only add test paths pinned before the writer started. */
export function regressionTargets(root: string, base: string) {
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      timeout: 3000,
      maxBuffer: 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  let manifest: unknown;
  try {
    manifest = JSON.parse(git('show', base + ':package.json'));
  } catch {
    return [];
  }
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    !('aip' in manifest) ||
    !manifest.aip ||
    typeof manifest.aip !== 'object' ||
    !('regressionTests' in manifest.aip)
  )
    return [];
  const pinned = rules.parse(manifest).aip.regressionTests;
  const paths = [
    ...git(
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--name-only',
      '-z',
      base,
      '--',
    ).split('\0'),
    ...git('ls-files', '--others', '--exclude-standard', '-z').split('\0'),
  ];
  return [
    ...new Set(
      pinned
        .filter(({ when }) =>
          paths.some((p) => (when.endsWith('/') ? p.startsWith(when) : p === when)),
        )
        .map((x) => x.test),
    ),
  ].sort();
}
