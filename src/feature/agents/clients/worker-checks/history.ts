import { lstatSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const result = z.object({
  target: z.string().max(4096),
  inputs: z.string().regex(/^[a-f0-9]{64}$/),
  exit: z.number().int().min(0).max(255),
  finished: z.number().int().positive(),
  output: z.object({ truncated: z.boolean() }).optional(),
});
type Result = z.infer<typeof result>;

export function readResult(file: string): Result | undefined {
  try {
    const stat = lstatSync(file);
    if (stat.isFile() && stat.size <= 16384)
      return result.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    // A crash, missing file or malformed local record never establishes success.
  }
  return undefined;
}

export function saveResult(file: string, value: Result) {
  const temporary = file + '.' + process.pid + '.tmp';
  writeFileSync(temporary, JSON.stringify(result.parse(value)), { flag: 'wx', mode: 0o600 });
  renameSync(temporary, file);
}

// Advisory only. The worker checks the current contents again on every request.
function recent(directory: string) {
  try {
    return readdirSync(directory)
      .filter((name) => /^[a-f0-9]{64}\.json$/.test(name))
      .flatMap((name) => {
        const entry = readResult(join(directory, name));
        return entry ? [{ ...entry, key: name.slice(0, 64) }] : [];
      })
      .sort((a, b) => b.finished - a.finished);
  } catch {
    return [];
  }
}

export function latestFailure(directory: string) {
  return recent(directory).find((entry) => entry.exit !== 0)?.key;
}

export function recentResults(directory: string): string[] {
  return recent(directory)
    .slice(0, 6)
    .map((entry) =>
      JSON.stringify({
        target: entry.target.slice(0, 320),
        exit: entry.exit,
        at: entry.finished,
        output: entry.output ? '--aip-output=' + entry.key + ':0' : undefined,
      }),
    );
}
