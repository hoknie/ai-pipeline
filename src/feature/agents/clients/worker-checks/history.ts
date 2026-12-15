import { lstatSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const result = z.object({
  target: z.string().max(4096),
  inputs: z.string().regex(/^[a-f0-9]{64}$/),
  exit: z.number().int().min(0).max(255),
  finished: z.number().int().positive(),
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
export function recentResults(directory: string): string[] {
  try {
    return readdirSync(directory)
      .filter((name) => /^[a-f0-9]{64}\.json$/.test(name))
      .slice(-256)
      .map((name) => readResult(join(directory, name)))
      .filter((entry): entry is Result => !!entry)
      .sort((a, b) => b.finished - a.finished)
      .slice(0, 6)
      .map((entry) =>
        JSON.stringify({
          target: entry.target.slice(0, 320),
          exit: entry.exit,
          at: entry.finished,
        }),
      );
  } catch {
    return [];
  }
}
