import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { launchProcess } from '../../../src/feature/agents/services/index.ts';

it.each(['stderr', 'partial stdout', 'multiline stdout'])(
  'observes %s data before exit without retaining payload or double-counting parsed lines',
  async (stream) => {
    const directory = mkdtempSync(join(tmpdir(), 'aip-output-observation-'));
    const lines: string[] = [];
    const lifecycle: [string, string][] = [];
    const payload = stream === 'multiline stdout' ? 'private-one\nprivate-two\n' : 'private-secret';
    const child = launchProcess(
      {
        command: process.execPath,
        args: [
          '-e',
          `process.${stream === 'stderr' ? 'stderr' : 'stdout'}.write(${JSON.stringify(payload)}); setInterval(() => {}, 1000);`,
        ],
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
          push: (line) => lines.push(line),
          usage: () => null,
          outcome: () => ({ sessionId: null, usage: null, error: null, denials: [] }),
        },
        onLifecycle: (kind, boundary) => {
          lifecycle.push([kind, boundary]);
        },
      },
    );
    let exited = false;
    void child.exited.then(() => {
      exited = true;
    });
    try {
      expect(await child.started).toBe(true);
      await vi.waitFor(() => expect(lifecycle).toContainEqual(['output', 'point']), {
        interval: 10,
      });
      expect(exited).toBe(false);
      expect(lifecycle.filter(([kind]) => kind === 'output')).toEqual([['output', 'point']]);
      if (stream !== 'multiline stdout') expect(lines).toEqual([]);
      expect(JSON.stringify(lifecycle)).not.toContain('private');
    } finally {
      child.stop();
      await child.exited;
      rmSync(directory, { recursive: true, force: true });
    }
    expect(lifecycle.filter(([kind]) => kind === 'output')).toHaveLength(1);
    if (stream === 'stderr') expect(lines).toEqual([]);
    else expect(lines).toEqual(payload.trimEnd().split('\n'));
    expect(lifecycle.at(-1)).toEqual(['process', 'end']);
  },
);
