import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const manifest = z.object({
  aip: z.object({ workerChecks: z.literal('affected') }),
});

export function enabled(root: string) {
  try {
    const file = join(root, 'package.json');
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) return false;
    return manifest.safeParse(JSON.parse(readFileSync(file, 'utf8'))).success;
  } catch {
    return false;
  }
}
