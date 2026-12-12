import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { launchProcess } from '../../../src/feature/agents/services/index.ts';
import { processGroupGone } from '../../../src/platform/process/index.ts';

it('a fake CLI exit is not proof that its SIGTERM-resistant descendant exited', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aip-unit-tree-'));
  const child = `process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000);`;
  const parent = `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', ${JSON.stringify(child)}], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    });
    child.once('message', () => process.exit(0));
  `;
  const fake = launchProcess(
    {
      command: process.execPath,
      args: ['-e', parent],
      env: {},
      files: [],
      sessionId: null,
    },
    {
      cwd: directory,
      logPath: join(directory, 'fake.log'),
      environment: {},
      drainMs: 20,
      parser: {
        push() {},
        usage: () => null,
        outcome: () => ({ sessionId: null, usage: null, error: null, denials: [] }),
      },
    },
  );
  try {
    const exit = await fake.exited;
    expect(exit.code).toBe(0);
    expect(exit.treeExited).toBe(false);
    expect(processGroupGone(fake.pid)).toBe(false);
  } finally {
    if (fake.pid !== undefined) {
      try {
        process.kill(-fake.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
    await fake.exited;
    rmSync(directory, { recursive: true, force: true });
  }
}, 10_000);
