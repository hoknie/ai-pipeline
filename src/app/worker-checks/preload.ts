// This lightweight import is inherited by npm, npx, direct binaries and Node wrappers.
// Load the actual policy only in a check process, never in Vitest's worker threads.
import { basename } from 'node:path';
import { isMainThread } from 'node:worker_threads';

const entry = basename(process.argv[1] ?? '');
const config = process.env.AIP_WORKER_CHECKS;
if (
  isMainThread &&
  config &&
  /^(npm(-cli\.js)?|vitest(\.mjs)?|tsc(\.js)?|prettier(\.cjs)?|eslint(\.js)?)$/.test(entry)
) {
  try {
    // Test fakes must never write their own sessions into the worker's live database.
    if (entry.startsWith('vitest')) delete process.env.OPENCODE_DB;
    const { guard } = await import('../../feature/agents/clients/worker-checks/index.ts');
    guard(entry, config, process.env);
  } catch (error) {
    console.error('[aip] Worker check refused:', (error as Error).message);
    process.exit(2);
  }
}
