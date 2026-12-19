import { lstatSync, readFileSync, renameSync, writeFileSync, writeSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { join } from 'node:path';
import { latestFailure, readResult } from './history.ts';

const limit = 4 * 1024 * 1024;
const pageSize = 6000;

/** Prefer the failure list, assertion and source location over progress and stack noise. */
export function failureSummary(text: string) {
  const lines = stripVTControlCharacters(text)
    .split(/\r?\n/)
    .map((line) => line.trim());
  const details = lines.filter((line) =>
    /^(FAIL\s|\w*Error:|❯ .*:\d+:\d+|[+-]\s|Expected:|Received:)/.test(line),
  );
  return (details.length ? details : lines.slice(-12))
    .map((line) => line.slice(0, 420))
    .join('\n')
    .slice(0, 3000);
}

/** Capture before shell filters. Keep the tail, including Vitest's final failure summary. */
export function captureOutput(file: string) {
  const buffer = Buffer.allocUnsafe(limit);
  let size = 0;
  let truncated = false;
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    stream.write = function (...args: Parameters<typeof write>) {
      const chunk =
        typeof args[0] === 'string'
          ? Buffer.from(args[0], typeof args[1] === 'string' ? args[1] : 'utf8')
          : Buffer.from(args[0].buffer, args[0].byteOffset, args[0].byteLength);
      const start = Math.max(0, chunk.length - limit);
      const offset = (size + start) % limit;
      const copied = chunk.copy(buffer, offset, start);
      if (start + copied < chunk.length) chunk.copy(buffer, 0, start + copied);
      size += chunk.length;
      truncated = size > limit;
      return write(...args);
    } as typeof write;
  }
  return () => {
    const tmp = file + '.' + process.pid + '.tmp';
    const offset = size % limit;
    const output = truncated
      ? Buffer.concat([buffer.subarray(offset), buffer.subarray(0, offset)])
      : buffer.subarray(0, size);
    writeFileSync(tmp, output, { flag: 'wx', mode: 0o600 });
    renameSync(tmp, file + '.output');
    const summary = failureSummary(output.toString('utf8'));
    if (summary) writeSync(2, '\n[aip] Failure details (data):\n' + summary + '\n');
    return { output: { truncated }, summary };
  };
}

/** This branch exits before Vitest loads. No arbitrary paths or extra runner arguments. */
export function showOutput(history: string, args: string[]): never {
  const match = /^--aip-output=(latest|[a-f0-9]{64}):(\d{1,5})$/.exec(args[0]!);
  if (!match || args.length !== 1) throw new Error('Expected --aip-output=latest:0');
  const key = match[1] === 'latest' ? latestFailure(history) : match[1];
  if (!key) throw new Error('No recorded failure in this group');
  const file = join(history, key + '.json');
  const result = readResult(file);
  if (!result?.output || !result.exit) throw new Error('No saved failure output');
  const path = file + '.output';
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > limit) throw new Error('Invalid saved output');
  const data = readFileSync(path, 'utf8');
  const page = Number(match[2]);
  const start = page * pageSize;
  if (start >= data.length && page) throw new Error('No such output page');
  const next = start + pageSize < data.length ? '--aip-output=' + key + ':' + (page + 1) : null;
  writeSync(
    1,
    JSON.stringify({
      target: result.target,
      exit: result.exit,
      truncated: result.output.truncated,
      next,
    }) +
      '\n' +
      data.slice(start, start + pageSize) +
      '\n',
  );
  process.exit(0);
}
