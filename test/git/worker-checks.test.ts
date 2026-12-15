import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { workerChecks } from '../../src/app/worker-checks/launch.ts';
import { createAgents } from '../../src/app/agents.ts';
import { conversationContext } from '../feature/agents/conversation-context.ts';
import { copyTemplateRepo } from '../fixtures/template-repo.ts';

const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aip worker ')));
  temporary.push(dir);
  const root = join(dir, 'repo');
  copyTemplateRepo(root, '{}', {
    'package.json': JSON.stringify({
      type: 'module',
      aip: { workerChecks: 'affected' },
      devDependencies: { vitest: '5.0.5' },
    }),
    '.gitignore': 'node_modules\n',
    'lib.ts': 'export const value = 1;',
    'affected.test.ts':
      "import {it,expect} from 'vitest'; import {value} from './lib.ts'; it('affected',()=>expect(value).toBe(2));",
    'irrelevant.test.ts':
      "import {it} from 'vitest'; it('unrelated',()=>{throw Error('should never run')});",
    'npm-cli.js': "throw Error('should never run')",
  });
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir');
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const checks = (attempt = 1, ms = 1800000) =>
    workerChecks(root, base, join(dir, 'logs', String(attempt)), ms)!;
  const run = (args: string[], attempt = 1, ms = 1800000) => {
    const env = {
      ...process.env,
      ...checks(attempt, ms).environment({}),
      HOME: dir,
      XDG_CONFIG_HOME: dir,
      XDG_STATE_HOME: dir,
      AIP_CLAUDE_BIN: join(dir, 'fake-claude'),
      AIP_OPENCODE_BIN: join(dir, 'fake-opencode'),
    };
    return spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8', timeout: 12000 });
  };
  return {
    root,
    base,
    dir,
    checks,
    run,
    write: (file: string, value: string) => writeFileSync(join(root, file), value),
  };
}
const vitest = resolve('node_modules/vitest/vitest.mjs');

it('wires the policy into agent launches and preserves existing runtime environment', () => {
  const { root, base, dir } = fixture();
  const runtime = createAgents({}).agents.runtimeFor('opencode');
  const ctx = conversationContext(
    'opencode',
    {
      worktree: root,
      checkScope: { base, timeoutMs: 1800000 },
      environment: { NODE_OPTIONS: '--no-warnings', PLAYWRIGHT_BROWSERS_PATH: '/existing' },
    },
    dir,
  );
  const launch = runtime.buildLaunch(ctx);
  expect(launch.env.NODE_OPTIONS).toContain('--no-warnings --import=file:');
  expect(launch.env.PLAYWRIGHT_BROWSERS_PATH).toBe('/existing');
  expect(launch.files[0]!.content).toContain('240 seconds');
  expect(ctx.input.workerCheckGuidance).toBeUndefined();
  expect(
    runtime.buildLaunch({ ...ctx, checkScope: undefined }).env.AIP_WORKER_CHECKS,
  ).toBeUndefined();
});

it('runs only affected targets and reuses the actual exit across attempts and note edits', () => {
  const { checks, run, write } = fixture();
  write('lib.ts', 'export const value = 2;');
  const command = [vitest, 'run', 'affected.test.ts', 'irrelevant.test.ts'];
  const first = run(command);
  expect(first.status, first.stdout + first.stderr).toBe(0);
  expect(first.stdout).toMatch(/1 of 2 test files/);
  expect(checks(2).guidance).toContain('"exit":0');
  write('tasks.md', 'done');
  const reused = run(
    [vitest, 'run', 'irrelevant.test.ts', './affected.test.ts', '--maxWorkers=2'],
    2,
  );
  expect(reused.stderr).toContain('Reused targeted Vitest exit 0');
  expect(reused.status).toBe(0);
  write('lib.ts', 'export const value = 3;');
  const failed = run(command, 2);
  expect(failed.status, failed.stdout + failed.stderr).toBe(1);
  expect(failed.stdout + failed.stderr).toContain('AssertionError');
  const again = run(command, 3);
  expect(again.status).toBe(1);
  expect(again.stderr).toContain('Reused targeted Vitest exit 1');
});

it('reserves four minutes for reports and never reuses an interrupted check', () => {
  const { checks, run, write } = fixture();
  expect(checks().guidance).toContain('240 seconds');
  write('vitest.mjs', 'setTimeout(() => {}, 10000)');
  const result = run(['vitest.mjs', 'run', 'affected.test.ts'], 1, 800);
  expect(result.status, result.stderr).toBe(124);
  expect(checks(2).guidance).not.toContain('"exit":');
  write('package.json', '{}');
  expect(checks()).toBeUndefined();
});

it('rejects empty intersections, broad commands, directories and new tests during the reserve', () => {
  const { run, write } = fixture();
  write('lib.ts', 'export const value = 2;');
  for (const args of [
    ['npm-cli.js', 'run', 'check'],
    ['npm-cli.js', 'test'],
    [vitest, 'run'],
    [vitest, 'run', '.'],
    [vitest, 'run', '--project', 'affected.test.ts'],
  ]) {
    const result = run(args);
    expect(result.status, result.stderr).toBe(2);
    expect(result.stderr).toContain('Only affected tests');
  }
  expect(run([vitest, 'run', 'irrelevant.test.ts']).status).toBe(1);
  expect(run([vitest, 'run', 'affected.test.ts'], 1, 1).stderr).toContain('Report reserve reached');
});
