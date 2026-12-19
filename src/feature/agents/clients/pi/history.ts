import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { parseLogLine } from '../../types/index.ts';

export const sessionId = z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/);
const header = z.object({ type: z.literal('session'), id: sessionId });
const turn = z.object({
  type: z.literal('message'),
  message: z.object({
    role: z.enum(['user', 'assistant']),
    content: z.union([z.string().min(1), z.array(z.unknown()).min(1)]),
  }),
});

export function history(directory: string, id: string) {
  if (!sessionId.safeParse(id).success) return null;
  try {
    const dir = join(directory, 'pi-sessions');
    const matches = readdirSync(dir, { withFileTypes: true }).filter(
      (e) => e.isFile() && e.name.endsWith('_' + id + '.jsonl'),
    );
    if (matches.length !== 1) return null;
    const path = join(dir, matches[0]!.name);
    if (statSync(path).size > 64 * 1024 * 1024) return null;
    const text = readFileSync(path, 'utf8');
    const [first, ...lines] = text.trimEnd().split('\n');
    if (
      !first ||
      header.parse(parseLogLine(first)).id !== id ||
      !lines.some((line) => turn.safeParse(parseLogLine(line)).success)
    )
      return null;
    return { path, hash: createHash('sha256').update(text).digest('hex') };
  } catch {
    return null;
  }
}
