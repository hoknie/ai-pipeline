import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { request } from '../../src/presentation/ipc/client/index.ts';
import { CODE_ONLY_CONFIG, PIPELINE_CONFIG } from '../daemon/harness.ts';
import { writeConfigDirectory } from '../fixtures/config.ts';
import { aip, runOf, sandbox, waitUntil } from './sandbox.ts';

interface QueueJson {
  runs: { system?: { kind: string; status: string; title?: string }[] }[];
}

const goDirectory = mkdtempSync(join(tmpdir(), 'aip-go-'));
const box0 = () => goDirectory;

describe('cli', () => {
  it('delivers a commit to the selected current branch and keeps unrelated staged work', async () => {
    const box = sandbox(
      `${CODE_ONLY_CONFIG}  delivery: { mode: commit, auto: true, keep: true }\n`,
    );
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: box.repo, encoding: 'utf8' }).trim();
    const base = git('rev-parse', 'HEAD');
    const branch = git('branch', '--show-current');
    writeFileSync(
      box.env.AIP_FAKE_SCRIPT!,
      JSON.stringify({ code: [{ write: { 'lib.ts': 'export const value = 2;\n' } }] }),
    );
    writeFileSync(join(box.repo, 'private.txt'), 'private\n');
    git('add', 'private.txt');
    const staged = git('rev-parse', ':private.txt');
    const started = await aip(
      box,
      'run',
      'start',
      'feature',
      '--task',
      'Delivery',
      '--delivery-mode',
      'commit',
      '--auto-deliver',
      '--delivery-branch',
      branch,
      '--delivery-branch-strategy',
      'existing',
      '--json',
    );
    expect(started.code, started.stderr).toBe(0);
    const { runId } = runOf(started.stdout);
    await waitUntil('target commit delivery', () => git('rev-parse', 'HEAD') !== base);
    await waitUntil('delivery applied', async () =>
      (await aip(box, 'run', 'show', runId)).stdout.includes('applied'),
    );
    expect(git('rev-parse', 'HEAD^')).toBe(base);
    expect(git('show', '--name-only', '--format=', 'HEAD')).toBe('lib.ts');
    expect(readFileSync(join(box.repo, 'lib.ts'), 'utf8')).toBe('export const value = 2;\n');
    expect(readFileSync(join(box.repo, 'private.txt'), 'utf8')).toBe('private\n');
    expect(git('rev-parse', ':private.txt')).toBe(staged);
    expect(git('diff', '--cached', '--name-only')).toBe('private.txt');
    expect(git('diff', '--name-only')).toBe('');
    const commit = git('rev-parse', 'HEAD');
    await aip(box, 'run', 'apply', runId);
    expect(git('rev-parse', 'HEAD')).toBe(commit);
    expect(git('diff', '--cached', '--name-only')).toBe('private.txt');
  });

  it('starts the daemon on first use and shows that there are no runs', async () => {
    const box = sandbox();
    expect(existsSync(box.socket)).toBe(false);
    const result = await aip(box, 'run', 'list');
    expect(result).toMatchObject({ code: 0, stdout: 'No runs yet.\n' });
    expect(await request(box.socket, 'ping', {})).toMatchObject({ pong: true });
  });

  it('runs a task, follows it with watch and shows status and group details', async () => {
    const box = sandbox();
    const started = await aip(box, 'run', 'start', 'feature', '--task', 'Add login', '--json');
    expect(started.code).toBe(0);
    const { runId } = runOf(started.stdout);
    const watched = await aip(box, 'run', 'watch', runId);
    expect(watched.code).toBe(0);
    expect(watched.stdout).toContain('finished');
    const status = await aip(box, 'run', 'show', runId);
    expect(status.stdout).toMatch(/add-login\s+merged\s+Reviewer/);
    const group = await aip(box, 'group', 'show', runId, 'add-login', '--tail', '5');
    expect(group.stdout).toContain('#2 Reviewer r1');
    expect(group.stdout).toContain('Log of attempt #2');
    const list = await aip(box, 'run', 'list');
    expect(list.stdout).toContain(runId);
  });

  it('starts groups from a file and reports wrong commands with exit code 1', async () => {
    const box = sandbox();
    const file = join(box.repo, '..', 'groups.yaml');
    writeFileSync(file, '- { title: One, task: first }\n- { title: Two, task: second }\n');
    const started = await aip(box, 'run', 'start', 'feature', '--groups', file);
    expect(started.stdout).toContain('Groups: one (One), two (Two)');
    const runId = /Run #\d+ (\w+) started/.exec(started.stdout)?.[1] ?? '';
    await aip(box, 'run', 'watch', runId);
    const retry = await aip(box, 'group', 'retry', runId, 'one');
    expect(retry.code).toBe(1);
    expect(retry.stderr).toContain('needs failed, cancelled or conflict');
    expect((await aip(box, 'run', 'start', 'feature')).stderr).toContain(
      'exactly one of --task and --groups',
    );
    expect((await aip(box, 'run', 'start', 'nope', '--task', 'x')).stderr).toContain(
      'unknown pipeline `nope`; known: feature',
    );
  });

  it('retries with the current specialists after --refresh-config', async () => {
    const typo = PIPELINE_CONFIG.replace(
      'reviewer: { name: Reviewer, permissions: read }',
      'reviewer: { name: Reviewer, permissions: read, model: opsu }',
    );
    const box = sandbox(typo);
    writeFileSync(
      box.env.AIP_FAKE_SCRIPT!,
      JSON.stringify({ review: [{ exitCode: 1, noReport: true }, {}] }),
    );
    const { runId } = runOf(
      (await aip(box, 'run', 'start', 'feature', '--task', 'login', '--json')).stdout,
    );
    await waitUntil('the failed review', async () =>
      (await aip(box, 'run', 'show', runId)).stdout.includes('failed'),
    );
    writeConfigDirectory(box.repo, PIPELINE_CONFIG.replace('max: 3', 'max: 100'));
    const broken = await aip(box, 'group', 'retry', runId, 'login', '--refresh-config');
    expect(broken.code).toBe(1);
    expect(broken.stderr).toContain('configuration not loaded: swarm.max');
    writeConfigDirectory(box.repo, typo.replace('model: opsu', 'model: opus'));
    const retried = await aip(box, 'group', 'retry', runId, 'login', '--refresh-config');
    expect(retried.code).toBe(0);
    await aip(box, 'run', 'watch', runId);
    const group = await aip(box, 'group', 'show', runId, 'login', '--json');
    expect(JSON.parse(group.stdout).warnings).toContain(
      'config refreshed: reviewer model opsu → opus',
    );
  });

  it('answers a question and cancels a run', async () => {
    const box = sandbox();
    writeFileSync(
      box.env.AIP_FAKE_SCRIPT!,
      JSON.stringify({
        code: [{ verdict: 'needs_human', feedback: 'Which login?' }, { hang: true }],
      }),
    );
    const { runId } = runOf(
      (await aip(box, 'run', 'start', 'feature', '--task', 'login', '--json')).stdout,
    );
    await waitUntil('the question of the group', async () =>
      (await aip(box, 'run', 'show', runId)).stdout.includes('needs_human'),
    );
    const answered = await aip(box, 'group', 'answer', runId, 'login', 'by', 'password');
    expect(answered.code).toBe(0);
    const groupCancelled = await aip(box, 'group', 'cancel', runId, 'login');
    expect(groupCancelled.stdout).toMatch(/login\s+cancelled/);
    const cancelled = await aip(box, 'run', 'cancel', runId);
    expect(cancelled.code).toBe(0);
  });

  it('cleans a finished run and refuses an active one', async () => {
    const box = sandbox();
    writeFileSync(box.env.AIP_FAKE_SCRIPT!, JSON.stringify({ code: [{ hang: true }] }));
    const { runId } = runOf(
      (await aip(box, 'run', 'start', 'feature', '--task', 'x', '--json')).stdout,
    );
    const refused = await aip(box, 'run', 'clean', runId);
    expect(refused).toMatchObject({ code: 1 });
    expect(refused.stderr).toContain('still active');
    await aip(box, 'run', 'cancel', runId);
    const cleaned = await aip(box, 'run', 'clean', runId, '--all');
    expect(cleaned.stdout).toContain(`removed refs/aip/${runId}/run`);
    const shown = JSON.parse((await aip(box, 'run', 'show', runId, '--json')).stdout) as {
      cleanedAt: number | null;
      cleanable: boolean;
    };
    expect(shown.cleanedAt).toEqual(expect.any(Number));
    expect(shown.cleanable).toBe(false);
    expect(
      execFileSync('git', ['for-each-ref', 'refs/aip/'], {
        cwd: box.repo,
        encoding: 'utf8',
      }).trim(),
    ).toBe('');
  });

  it('skips a step of a running run, brings it back with --off and refuses a passed step', async () => {
    const box = sandbox();
    writeFileSync(box.env.AIP_FAKE_SCRIPT!, JSON.stringify({ code: [{ hang: true }] }));
    const { runId } = runOf(
      (await aip(box, 'run', 'start', 'feature', '--task', 'x', '--json')).stdout,
    );
    const skipped = await aip(box, 'run', 'skip', runId, 'review');
    expect(skipped.code).toBe(0);
    expect(skipped.stdout).toContain('Skipped steps: Reviewer (review)');
    const back = await aip(box, 'run', 'skip', runId, 'review', '--off', '--json');
    const view = JSON.parse(back.stdout) as { steps: { id: string; skipped: boolean }[] };
    expect(view.steps.find((entry) => entry.id === 'review')?.skipped).toBe(false);
    const unknown = await aip(box, 'run', 'skip', runId, 'nope');
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain('unknown step');
    await aip(box, 'run', 'cancel', runId);
  });

  it('switches a running run to another variant and refuses an unknown one', async () => {
    const box = sandbox(
      `${PIPELINE_CONFIG}      variants:
        strong:
          steps:
            code: { model: opus }
`,
    );
    writeFileSync(box.env.AIP_FAKE_SCRIPT!, JSON.stringify({ code: [{ hang: true }] }));
    const { runId } = runOf(
      (await aip(box, 'run', 'start', 'feature', '--task', 'x', '--json')).stdout,
    );
    const switched = await aip(box, 'run', 'variant', runId, 'strong');
    expect(switched.code).toBe(0);
    expect(switched.stdout).toContain('strong');
    const view = JSON.parse((await aip(box, 'run', 'variant', runId, 'default', '--json')).stdout);
    expect(view.variant).toBe('default');
    const unknown = await aip(box, 'run', 'variant', runId, 'nope');
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain('unknown variant `nope`');
    await aip(box, 'run', 'cancel', runId);
  });

  it('lists finished runs to clean', async () => {
    const box = sandbox();
    const empty = await aip(box, 'run', 'clean');
    expect(empty.stdout).toContain('No finished runs to clean.');
    expect(JSON.parse((await aip(box, 'run', 'clean', '--json')).stdout)).toEqual([]);

    writeFileSync(box.env.AIP_FAKE_SCRIPT!, JSON.stringify({ code: [{ hang: true }] }));
    await aip(box, 'queue', 'parallel', '2');
    const first = runOf(
      (await aip(box, 'run', 'start', 'feature', '--title', 'First', '--task', 'a', '--json'))
        .stdout,
    );
    const second = runOf(
      (await aip(box, 'run', 'start', 'feature', '--title', 'Second', '--task', 'b', '--json'))
        .stdout,
    );
    await aip(box, 'run', 'cancel', first.runId);

    const listed = await aip(box, 'run', 'clean');
    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain(first.runId);
    expect(listed.stdout).toContain('First');
    expect(listed.stdout).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(listed.stdout).toContain('aip run clean <run-id>');
    expect(listed.stdout).not.toContain(second.runId);

    const json = JSON.parse((await aip(box, 'run', 'clean', '--json')).stdout) as Record<
      string,
      unknown
    >[];
    expect(json).toHaveLength(1);
    expect(json[0]).toMatchObject({ id: first.runId, title: 'First', repository: box.repo });
    expect(typeof json[0]!.finishedAt).toBe('number');

    expect((await aip(box, 'run', 'clean', '--all')).code).toBe(1);
    expect((await aip(box, 'run', 'clean', first.runId, '--json')).code).toBe(1);

    await aip(box, 'run', 'clean', first.runId);
    expect(JSON.parse((await aip(box, 'run', 'clean', '--json')).stdout)).toEqual([]);
    await aip(box, 'run', 'cancel', second.runId);
  });

  it('does not list a run whose task stands in the queue', async () => {
    const box = sandbox();
    writeFileSync(box.env.AIP_FAKE_SCRIPT!, JSON.stringify({ code: [{ hang: true }] }));
    const { runId } = runOf(
      (await aip(box, 'run', 'start', 'feature', '--task', 'a', '--json')).stdout,
    );
    await aip(box, 'run', 'cancel', runId);
    const before = JSON.parse((await aip(box, 'run', 'clean', '--json')).stdout) as {
      id: string;
    }[];
    expect(before.map((run) => run.id)).toEqual([runId]);

    expect((await aip(box, 'queue', 'return', runId)).code).toBe(0);
    expect(JSON.parse((await aip(box, 'run', 'clean', '--json')).stdout)).toEqual([]);
    const refused = await aip(box, 'run', 'clean', runId);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('run is in the queue; remove its task to clean it up');
  });

  it('checks the configuration, prints CLI versions and warns about full permissions', async () => {
    const box = sandbox(
      PIPELINE_CONFIG.replace(
        'coder: { name: Coder }',
        'coder: { name: Coder, permissions: full }',
      ),
    );
    const result = await aip(box, 'config', 'check');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('workspace_dir: .aip');
    expect(result.stdout).toMatch(/claude: .*fakes\/claude/);
    expect(result.stdout).toContain('Warning: specialist `coder` has permissions: full');
    expect(result.stdout).toContain('mode: worktree');
    expect(result.stdout).toContain('mcp: isolated');
    expect(result.stdout).toContain('auto: true');
    writeConfigDirectory(box.repo, 'swarm:\n  max: 0\n');
    const broken = await aip(box, 'config', 'check');
    expect(broken.code).toBe(1);
    expect(broken.stderr).toContain('swarm.max: must be an integer from 1 to 32');
  });

  it('prints the actions and the pipeline points in aip config check', async () => {
    const box = sandbox(
      PIPELINE_CONFIG.replace(
        '  pipelines:',
        `  actions:
    lint: { run: "npm run lint", timeout: 600 }
  stages:
    before_delivery: [lint]
  pipelines:`,
      ),
    );
    const result = await aip(box, 'config', 'check');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('actions:');
    expect(result.stdout).toMatch(
      /lint:\n\s+run: npm run lint\n\s+timeout: 600\n\s+on_failure: stop/,
    );
    expect(result.stdout).toMatch(/stages:\n\s+before_delivery:\n\s+- lint/);
  });

  it('prints the variants of a pipeline in aip config check, and nothing for a pipeline without', async () => {
    const plain = await aip(sandbox(), 'config', 'check');
    expect(plain.stdout).not.toContain('variants:');
    const box = sandbox(
      `${PIPELINE_CONFIG}      variants:
        light:
          skip: [review]
          steps:
            code: { model: haiku }
`,
    );
    const result = await aip(box, 'config', 'check');
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(
      /variants:\n\s+light:\n\s+skip:\n\s+- review\n\s+steps:\n\s+code:\n\s+model: haiku/,
    );
  });

  it('prints a multi-line script of an action as a string in aip config check', async () => {
    const box = sandbox(
      PIPELINE_CONFIG.replace(
        '  pipelines:',
        `  actions:
    lint:
      run: |
        npm run lint
        npm test
  stages:
    before_delivery: [lint]
  pipelines:`,
      ),
    );
    const result = await aip(box, 'config', 'check');
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/lint:\n\s+run: \|\n\s+npm run lint\n\s+npm test\n\s+timeout/);
  });

  it('rejects a list in `run` with the path of the field', async () => {
    const box = sandbox(
      PIPELINE_CONFIG.replace(
        '  pipelines:',
        `  actions:
    lint: { run: ["npm run lint", "npm test"] }
  pipelines:`,
      ),
    );
    const result = await aip(box, 'config', 'check');
    expect(result.code).not.toBe(0);
    expect(result.stdout + result.stderr).toContain('swarm.actions.lint.run');
  });

  it('shows the action of a run in aip run show', async () => {
    const box = sandbox(
      PIPELINE_CONFIG.replace(
        '  pipelines:',
        `  actions:
    lint: { run: "true" }
  stages:
    before_delivery: [lint]
  pipelines:`,
      ),
    );
    const started = await aip(box, 'run', 'start', 'feature', '--task', 'Add login', '--json');
    const { runId } = runOf(started.stdout);
    await aip(box, 'run', 'watch', runId);
    const shown = await aip(box, 'run', 'show', runId);
    expect(shown.stdout).toContain('before_delivery:lint');
    const json = JSON.parse((await aip(box, 'run', 'show', runId, '--json')).stdout) as {
      system: { kind: string; point: string | null; status: string }[];
      groups: { slug: string }[];
    };
    expect(json.system).toContainEqual(
      expect.objectContaining({ kind: 'action', point: 'before_delivery', status: 'done' }),
    );
    expect(json.groups.map((group) => group.slug).every((slug) => !slug.startsWith('_'))).toBe(
      true,
    );
  });

  it('shows a running action in aip queue list', async () => {
    const box = sandbox(
      PIPELINE_CONFIG.replace(
        '  pipelines:',
        `  actions:
    wait: { run: "while [ ! -f ${join(box0(), 'go')} ]; do sleep 0.05; done" }
  stages:
    before_delivery: [wait]
  pipelines:`,
      ),
    );
    const started = await aip(box, 'run', 'start', 'feature', '--task', 'Add login', '--json');
    const { runId } = runOf(started.stdout);
    await waitUntil('the running action', async () => {
      const json = JSON.parse((await aip(box, 'queue', 'list', '--json')).stdout) as QueueJson;
      return json.runs.some((run) => run.system?.some((row) => row.status === 'running'));
    });
    const json = JSON.parse((await aip(box, 'queue', 'list', '--json')).stdout) as QueueJson;
    const row = json.runs.flatMap((run) => run.system ?? []).find((step) => step.kind === 'action');
    expect(row).toMatchObject({ kind: 'action', status: 'running', title: 'wait' });
    expect((await aip(box, 'queue', 'list')).stdout).toContain('wait');
    writeFileSync(join(goDirectory, 'go'), '');
    await aip(box, 'run', 'watch', runId);
  });
});
