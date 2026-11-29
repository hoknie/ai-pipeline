import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// A chunk above this size makes Vite warn; the budget is fixed here, not read from the build config.
const maxChunkBytes = 500_000;
// The isolated classic worker embeds both diagram engines and Graphviz Wasm.
// Its CSP forbids loading further scripts, so it cannot use the panel's chunk budget.
const maxDiagramWorkerBytes = 6_000_000;
const diagramWorker = /^diagram\.worker-[\w-]+\.js$/;

let outDir = '';
let buildOutput = '';

describe('web bundle', () => {
  beforeAll(() => {
    outDir = mkdtempSync(join(tmpdir(), 'aip-web-bundle-'));
    // NODE_ENV=production: Vitest sets `test`, which would build development React.
    const result = spawnSync(
      resolve('node_modules/.bin/vite'),
      ['build', '--config', 'web/vite.config.ts', '--outDir', outDir, '--emptyOutDir'],
      { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production' } },
    );
    if (result.status !== 0) {
      throw new Error(`vite build failed (${result.status}):\n${result.stdout}\n${result.stderr}`);
    }
    buildOutput = `${result.stdout}\n${result.stderr}`;
  }, 60_000);

  afterAll(() => {
    if (outDir) rmSync(outDir, { recursive: true, force: true });
  });

  it('keeps dynamic imports effective', () => {
    expect(buildOutput).not.toContain('[INEFFECTIVE_DYNAMIC_IMPORT]');
  });

  it('keeps panel chunks and the isolated diagram worker within their size budgets', () => {
    const assets = join(outDir, 'assets');
    const files = readdirSync(assets).filter((name) => name.endsWith('.js'));
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((name) => diagramWorker.test(name))).toHaveLength(1);
    const oversized = files
      .map((name) => ({
        name,
        size: statSync(join(assets, name)).size,
        budget: diagramWorker.test(name) ? maxDiagramWorkerBytes : maxChunkBytes,
      }))
      .filter((file) => file.size > file.budget)
      .map((file) => `${file.name}: ${file.size} bytes (budget ${file.budget})`);
    expect(oversized, 'scripts larger than their size budget').toEqual([]);
  });
});
