import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { regressionTargets } from './regressions.ts';
import { randomUUID } from 'node:crypto';
import { readScenarios } from './scenarios.ts';
import { digest, snapshot } from './inputs.ts';
import { readResult, saveResult, recordFailure } from './history.ts';
import { captureOutput, showOutput } from './output.ts';

const policy = z.object({
  root: z.string().min(1),
  history: z.string().min(1),
  base: z.string().regex(/^[a-f0-9]{40,64}$/),
  stopAt: z.number().int().positive(),
});
type Policy = z.infer<typeof policy>;

export function feedbackPolicy(raw: string) {
  return policy.extend({ deadline: z.number().int().positive() }).parse(JSON.parse(raw));
}

function refuse(): never {
  throw new Error(
    'Only affected tests are permitted. Use npx vitest run with 1–8 exact test file paths. No full gate.',
  );
}

function targets(args: string[], root: string) {
  const files = new Set<string>();
  const options: string[] = [];
  if (args[0] !== 'run' || realpathSync('.') !== root) refuse();
  for (let i = 1; i < args.length; i++) {
    const item = args[i]!;
    if (item.startsWith('-')) {
      const [name, inline] = item.split('=', 2);
      if (!['--project', '--reporter', '--maxWorkers', '-t', '--testNamePattern'].includes(name!))
        refuse();
      const value = inline ?? args[++i];
      if (!value || value.startsWith('-')) refuse();
      if (name === '--reporter' || name === '--maxWorkers') continue;
      options.push((name === '-t' ? '--testNamePattern' : name) + '=' + value);
    } else {
      const path = relative(root, resolve(item));
      if (
        path.startsWith('..') ||
        path.startsWith('-') ||
        !/\.(test|spec)\.[cm]?[jt]sx?$/.test(path) ||
        !lstatSync(path).isFile() ||
        realpathSync(path) !== resolve(path)
      )
        refuse();
      files.add(path);
    }
  }
  if (!files.size || files.size > 8) refuse();
  return { options: options.sort(), files: [...files].sort() };
}

function acquire(lock: string) {
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0) refuse();
    try {
      process.kill(pid, 0);
      throw new Error('A matching check is still running. Do not start another.');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
      unlinkSync(lock);
    }
  }
  writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
}

function selection(config: Policy, args: string[]) {
  const selected = targets(args, config.root);
  if (selected.options.length) return selected;
  const extra = regressionTargets(config.root, config.base).filter(
    (path) => !selected.files.includes(path),
  );
  if (!extra.length) return selected;
  if (extra.length + selected.files.length > 8)
    throw Error(
      'More than eight targets with pinned regressions: ' +
        JSON.stringify(extra) +
        '. Use smaller batches or a project filter and verify pinned tests separately.',
    );
  const combined = targets(['run', ...selected.files, ...extra], config.root);
  console.error(
    '[aip] Pinned regression targets (still subject to --changed): ' + JSON.stringify(extra),
  );
  return combined;
}

function resultKey(inputs: string, target: string, env: NodeJS.ProcessEnv) {
  return digest([
    'scenario-summary-v1',
    inputs,
    target,
    process.version,
    env.AIP_E2E,
    Object.entries(env)
      .filter(([k]) => k.endsWith('_BROWSER') || k === 'PLAYWRIGHT_BROWSERS_PATH')
      .sort(),
  ]);
}

function begin(config: Policy, args: string[], env: NodeJS.ProcessEnv) {
  const { root, base, history, stopAt } = config;
  if (args[0]?.startsWith('--aip-output')) showOutput(history, args);
  const selected = selection(config, args);
  const target = JSON.stringify([...selected.options, ...selected.files]);
  if (target.length > 4096) refuse();
  const inputs = snapshot(root, base);
  const key = resultKey(inputs, target, env);
  mkdirSync(history, { recursive: true, mode: 0o700 });
  const file = join(history, key + '.json');
  const lock = file + '.lock';
  acquire(lock);
  const previous = readResult(file);
  if (previous && previous.inputs === inputs && previous.target === target) {
    unlinkSync(lock);
    if (previous.summary) {
      recordFailure(file, target, previous.exit, previous.summary);
      console.error(previous.summary);
    }
    if (previous.output) console.error('[aip] Saved diagnostics: --aip-output=' + key + ':0');
    console.error(
      '[aip] Reused targeted Vitest exit ' + previous.exit + ' for identical inputs: ' + target,
    );
    process.exit(previous.exit);
  }
  const left = stopAt - Date.now();
  if (left <= 0) {
    unlinkSync(lock);
    throw new Error('Report reserve reached. Save progress and send swarm_report now.');
  }
  const report = join(history, randomUUID() + '.vitest.json');
  process.argv.splice(
    2,
    Infinity,
    'run',
    ...selected.options,
    ...selected.files.map((file) => resolve(file)),
    '--changed=' + base,
    '--passWithNoTests=false',
    '--maxWorkers=1',
    '--reporter=default',
    '--reporter=json',
    '--outputFile.json=' + report,
  );
  console.error(
    '[aip] Targeted Vitest only. ' + Math.floor(left / 1000) + 's until report reserve.',
  );
  const timer = setTimeout(() => {
    console.error('[aip] Stopped at report reserve. Save progress and report remaining work.');
    process.exit(124);
  }, left).unref();
  const saveOutput = captureOutput(file);
  process.on('exit', (exit) => {
    clearTimeout(timer);
    try {
      const failure = exit && exit !== 124 ? saveOutput() : undefined;
      if (failure) recordFailure(file, target, exit, failure.summary);
      if (exit !== 124 && snapshot(root, base) === inputs)
        saveResult(file, {
          inputs,
          target,
          exit,
          finished: Date.now(),
          scenarios: readScenarios(report),
          ...failure,
        });
    } catch {
      console.error('[aip] Unable to preserve targeted check result.');
    } finally {
      try {
        unlinkSync(report);
      } catch {
        /* Aborted before the reporter wrote a result. */
      }
      unlinkSync(lock);
    }
  });
}

export function guard(entry: string, raw: string, env: NodeJS.ProcessEnv) {
  const config = policy.parse(JSON.parse(raw));
  const args = process.argv.slice(2);
  if (entry.startsWith('vitest')) return begin(config, args, env);
  if (entry.startsWith('npm')) {
    const words = args.filter((arg) => !arg.startsWith('-'));
    if (
      ['test', 't', 'tst', 'it', 'install-test'].includes(words[0] ?? '') ||
      (['run', 'run-script', 'rum', 'urn'].includes(words[0] ?? '') &&
        /^(check|test|typecheck|lint|verify)(:|$)/.test(words[1] ?? ''))
    )
      refuse();
  } else if (entry.startsWith('tsc')) {
    if (env.npm_lifecycle_event !== 'build') refuse();
  } else if (args.some((arg) => arg === '.' || arg === './' || arg.includes('*'))) refuse();
}
