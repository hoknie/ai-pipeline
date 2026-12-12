import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { launchProcess } from '../../src/feature/agents/services/index.ts';
import type { OutputParser } from '../../src/feature/agents/types/index.ts';

const parser: OutputParser = {
  push() {},
  usage: () => null,
  outcome: () => ({ sessionId: null, usage: null, error: null, denials: [] }),
};

describe('supervisor tree lifecycle', () => {
  it('cancels escalation once the contained tree is proven gone', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'aip-contained-'));
    const kill = vi.spyOn(process, 'kill');
    const child = launchProcess(
      {
        command: process.execPath,
        args: ['-e', 'setInterval(()=>{},1000)'],
        env: {},
        files: [],
        sessionId: null,
      },
      {
        cwd: directory,
        logPath: join(directory, 'log'),
        parser,
        environment: process.env,
        drainMs: 10,
        graceMs: 500,
        processTreeContained: true,
        watchWriterTree: true,
      },
    );
    try {
      await child.started;
      child.stop();
      await child.exited;
      await Promise.race([
        child.treeExited,
        wait(5000).then(() => {
          throw new Error('missing proof');
        }),
      ]);
      await wait(600);
      child.stop();
      expect(kill.mock.calls.some((call) => call[1] === 'SIGKILL')).toBe(false);
    } finally {
      child.stop();
      kill.mockRestore();
    }
  });
  it('retains stop escalation after CLI exit and eventually proves a contained group exited', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'aip-contained-'));
    const script = `
      const { spawn } = require('node:child_process');
      spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],
        { stdio: 'ignore' });
      setTimeout(() => process.exit(), 300);
    `;
    const child = launchProcess(
      { command: process.execPath, args: ['-e', script], env: {}, files: [], sessionId: null },
      {
        cwd: directory,
        logPath: join(directory, 'log'),
        parser,
        environment: process.env,
        drainMs: 10,
        graceMs: 400,
        processTreeContained: true,
        watchWriterTree: true,
      },
    );
    try {
      expect(await child.exited).toMatchObject({ treeExited: false });
      // The fixed test script cannot change sessions; unlike arbitrary runtimes,
      // this environment supplies the containment precondition explicitly.
      await Promise.race([
        child.treeExited,
        wait(5000).then(() => {
          throw new Error('tree did not exit');
        }),
      ]);
    } finally {
      child.stop();
    }
  });
  it('confirms spawn failure without claiming actual runtime', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'aip-tree-'));
    const child = launchProcess(
      { command: join(directory, 'missing'), args: [], env: {}, files: [], sessionId: null },
      {
        cwd: directory,
        logPath: join(directory, 'log'),
        parser,
        environment: {},
      },
    );
    expect(await child.started).toBe(false);
    expect(await child.exited).toMatchObject({ started: false, treeExited: true });
    await child.treeExited;
  });

  it('retains the barrier instead of signalling an ambiguous reparented PID after CLI exit', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'aip-tree-'));
    const marker = join(directory, 'writes');
    const descendant = `
      const { appendFileSync } = require('node:fs');
      process.on('SIGTERM', () => {});
      setInterval(() => appendFileSync(${JSON.stringify(marker)}, 'x'), 20);
      setTimeout(() => process.exit(), 2500);
    `;
    const script = `
      const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}],
        { detached: true, stdio: 'ignore' });
      child.unref();
      setTimeout(() => process.exit(), 500);
    `;
    const child = launchProcess(
      { command: process.execPath, args: ['-e', script], env: {}, files: [], sessionId: null },
      {
        cwd: directory,
        logPath: join(directory, 'log'),
        parser,
        environment: process.env,
        drainMs: 10,
        graceMs: 50,
        watchWriterTree: true,
      },
    );
    try {
      expect(await child.started).toBe(true);
      expect(await child.exited).toMatchObject({ started: true, treeExited: false });
      await wait(300);
      const afterKill = readFileSync(marker, 'utf8');
      expect(afterKill.length).toBeGreaterThan(0);
      await wait(200);
      expect(readFileSync(marker, 'utf8').length).toBeGreaterThan(afterKill.length);
      let proved = false;
      void child.treeExited?.then(() => {
        proved = true;
      });
      await wait(20);
      expect(proved).toBe(false);
    } finally {
      child.stop();
      // The escaped fake has its own bounded lifetime; await it rather than send a
      // signal to a historical PID with no reliable identity.
      await wait(2600);
    }
  });
});
