import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import feedback from '../../src/app/worker-checks/feedback.ts';
import { workerChecks } from '../../src/app/worker-checks/launch.ts';
import { createAgents } from '../../src/app/agents.ts';
import { conversationContext } from '../feature/agents/conversation-context.ts';
import { copyTemplateRepo } from '../fixtures/template-repo.ts';

const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(regressionTests?: { when: string; test: string }[]) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aip worker ')));
  temporary.push(dir);
  const root = join(dir, 'repo');
  copyTemplateRepo(root, '{}', {
    'package.json': JSON.stringify({
      type: 'module',
      aip: { workerChecks: 'affected', regressionTests },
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
      OPENCODE_DB: join(dir, 'worker.db'),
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
  const config = JSON.parse(launch.files[0]!.content);
  const plugin = fileURLToPath(config.plugin.at(-1));
  const files = new Map(launch.files.map((file) => [file.path, file.content]));
  const manifest = JSON.parse(files.get(join(plugin, 'package.json'))!);
  expect(manifest.type).toBe('module');
  expect(files.get(join(plugin, manifest.exports))).toContain('/worker-checks/feedback.ts');
  expect(launch.files[0]!.content).toContain('Batch independent file reads');
  expect(launch.files[0]!.content).not.toContain('Check time with date');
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
  expect(checks(2).records.join('')).toContain('"exit":0');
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
  expect(again.stderr).toContain('AssertionError');
  write('lib.ts', 'export const value = 2;');
  const saved = run([vitest, '--aip-output=latest:0'], 4, 1);
  expect(saved.status, saved.stderr).toBe(0);
  expect(saved.stdout).toContain('AssertionError');
  expect(saved.stdout).toContain('affected.test.ts');
  expect(saved.stdout).toContain('"exit":1');
  expect(run([vitest, '--aip-output=../foreign:0']).status).toBe(2);
  expect(run([vitest, '--aip-output=latest:0', 'run']).status).toBe(2);
});

it('adds pinned cases on the changed path, surfaces fresh labels and drops them after edits', () => {
  const { write, run, checks } = fixture([{ when: 'lib.ts', test: 'affected.test.ts' }]);
  write('lib.ts', 'export const value=42;');
  const failed = run([vitest, 'run', 'irrelevant.test.ts']);
  expect(failed.status, failed.stderr).toBe(1);
  expect(failed.stderr).toContain('Pinned regression targets');
  const current = checks(2);
  expect(current.records.join('')).toContain('Matching inputs');
  expect(current.records.join('')).toContain('"failures":["affected"]');
  expect(current.guidance).not.toContain('affected.test.ts');
  write('lib.ts', 'export const value=2;');
  expect(checks(3).records.join('')).not.toContain('Matching inputs');
  const fixed = run([vitest, 'run', 'irrelevant.test.ts'], 3);
  expect(fixed.status, fixed.stderr).toBe(0);
  expect(checks(4).records.join('')).toContain('"passed":1');
  expect(checks(4).records.join('')).not.toContain('"exit":1');
});
it('never broadens a named check or accepts parent paths in a pinned rule', () => {
  const { write, run } = fixture([{ when: 'lib.ts', test: '../outside.test.ts' }]);
  write(
    'package.json',
    JSON.stringify({ type: 'module', aip: { workerChecks: 'affected', regressionTests: [] } }),
  );

  write('lib.ts', 'export const value=2;');
  expect(run([vitest, 'run', 'affected.test.ts']).status).toBe(2);
  expect(run([vitest, 'run', 'affected.test.ts', '-t', 'affected']).status).toBe(0);
});

it('pages filtered diagnostics without loading Vitest again or sharing the worker database', () => {
  const { run, write } = fixture();
  write(
    'vitest.mjs',
    "console.error('x'.repeat(7000) + 'stack-end'); process.exitCode = process.env.OPENCODE_DB ? 3 : 1;",
  );
  expect(run(['vitest.mjs', 'run', 'affected.test.ts']).status).toBe(1);
  write('vitest.mjs', "throw Error('runner reloaded')");
  const first = run(['vitest.mjs', '--aip-output=latest:0']);
  const { next } = JSON.parse(first.stdout.split('\n')[0]!);
  expect(next).toMatch(/^--aip-output=[a-f0-9]{64}:1$/);
  const second = run(['vitest.mjs', next], 2);
  expect(second.stdout).toContain('stack-end');
  expect(second.stdout).toContain('"next":null');
});

it('reserves four minutes for reports and never reuses an interrupted check', () => {
  const { checks, run, write } = fixture();
  expect(checks().guidance).toContain('240 seconds');
  write('vitest.mjs', 'setTimeout(() => {}, 10000)');
  const result = run(['vitest.mjs', 'run', 'affected.test.ts'], 1, 800);
  expect(result.status, result.stderr).toBe(124);
  expect(checks(2).records.join('')).not.toContain('"exit":');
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

it('delivers time and failure data after filtering and prevents identical denied retries', async () => {
  const { checks, run, write } = fixture();
  const callbacks = new Map<
    string,
    Parameters<Parameters<typeof feedback.setup>[0]['tool']['hook']>[1]
  >();
  vi.stubEnv('AIP_WORKER_CHECKS', checks().environment({}).AIP_WORKER_CHECKS);
  try {
    await feedback.setup({ tool: { hook: async (name, fn) => callbacks.set(name, fn) } });
  } finally {
    vi.unstubAllEnvs();
  }
  const before = callbacks.get('execute.before')!;
  const after = callbacks.get('execute.after')!;
  const event = { tool: 'shell', id: 'run', input: { command: 'npx vitest run affected.test.ts' } };
  before(event);
  write(
    'vitest.mjs',
    "console.error('FAIL affected.test.ts > adds numbers\\nAssertionError: expected 3 to equal 2'); process.exitCode=1;",
  );
  expect(run(['vitest.mjs', 'run', 'affected.test.ts']).status).toBe(1);
  const result = { content: 'filtered', output: 'original' };
  after({ ...event, status: 'completed', result });
  expect(result.content).toContain('filtered');
  expect(result.content).toContain('work left');
  expect(result.content).toContain('FAIL affected.test.ts');
  expect(result.content).toContain('AssertionError');
  expect(result.output).toBe('original');
  const read = { content: [{ type: 'text', text: 'file' }] };
  after({ tool: 'read', id: 'read', status: 'completed', result: read });
  expect(read.content.at(-1)?.text).toContain('until timeout');
  expect(read.content.at(-1)?.text).not.toContain('FAIL');
  after({ ...event, status: 'error', error: { message: 'Permission denied: shell' } });
  expect(() => before(event)).toThrow(/Already denied/);
  expect(() =>
    before({ ...event, input: { command: 'npx vitest --aip-output=latest:0' } }),
  ).not.toThrow();
});
