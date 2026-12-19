import { scenarioSchema, scenarioSummary } from './scenarios.ts';
import { lstatSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const result = z.object({
  target: z.string().max(4096),
  inputs: z.string().regex(/^[a-f0-9]{64}$/),
  exit: z.number().int().min(0).max(255),
  finished: z.number().int().positive(),
  scenarios: scenarioSchema.optional(),
  summary: z.string().max(3000).optional(),
  output: z.object({ truncated: z.boolean() }).optional(),
});
type Result = z.infer<typeof result>;

export function readResult(file: string): Result | undefined {
  try {
    const stat = lstatSync(file);
    if (stat.isFile() && stat.size <= 32768)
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

// Separate diagnostics from reusable results: another worker can edit the tree during a check.
export function recordFailure(file: string, target: string, exit: number, summary: string) {
  const tmp = file + '.' + process.pid + '.failure.tmp';
  try {
    writeFileSync(tmp, JSON.stringify({ target, exit, summary, finished: Date.now() }), {
      flag: 'wx',
      mode: 0o600,
    });
    renameSync(tmp, file + '.failure');
  } catch {
    // Advisory only. Never alter the test exit or a saved result.
  }
}

const failure = result.pick({ target: true, exit: true, finished: true, summary: true });

export function failureDetails(directory: string, since: number) {
  try {
    return readdirSync(directory)
      .filter((name) => /^[a-f0-9]{64}\.json\.failure$/.test(name))
      .flatMap((name) => {
        const file = join(directory, name);
        const stat = lstatSync(file);
        if (!stat.isFile() || stat.size > 32768 || stat.mtimeMs + 1000 < since) return [];
        const entry = failure.parse(JSON.parse(readFileSync(file, 'utf8')));
        return entry.finished >= since ? [JSON.stringify(entry)] : [];
      })
      .slice(0, 3)
      .join('\n')
      .slice(0, 5000);
  } catch {
    return '';
  }
}

export function matchingResults(directory: string, inputs: string) {
  const entries = recent(directory).filter((x) => x.inputs === inputs);
  const rows = entries.sort((a, b) => Number(b.exit !== 0) - Number(a.exit !== 0));
  const result: string[] = [];
  let size = 0;
  for (const row of rows.slice(0, 6)) {
    const line =
      JSON.stringify({ target: row.target.slice(0, 160), exit: row.exit }) +
      (row.scenarios ? ' ' + scenarioSummary(row.scenarios, row.exit) : '');
    if (size + line.length > 3000) break;
    size += line.length;
    result.push(line);
  }
  if (result.length < entries.length)
    result.push('Additional check results omitted: ' + (entries.length - result.length));
  return result;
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
