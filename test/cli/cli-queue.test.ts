import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { describe, expect, it } from 'vitest';

import { MANUAL_CONFIG, PIPELINE_CONFIG } from '../daemon/harness.ts';
import { copyTemplateRepo } from '../fixtures/template-repo.ts';
import { waitValue } from '../fixtures/wait-until.ts';
import { aip, main, sandbox, waitUntil } from './sandbox.ts';

describe('cli', () => {
  const fillQueue = async (box: ReturnType<typeof sandbox>) => {
    writeFileSync(
      join(box.repo, 'groups.yaml'),
      '- { title: Sign in, task: form }\n- { title: Sign out, task: button }\n',
    );
    await aip(box, 'queue', 'add', 'feature', '--task', 'first task');
    await aip(box, 'queue', 'add', 'feature', '--groups', 'groups.yaml', '--title', 'Two groups');
    await aip(box, 'queue', 'add', 'feature', '--task', 'third');
    return JSON.parse((await aip(box, 'queue', 'list', '--json')).stdout) as {
      items: { id: string; task: string | null }[];
    };
  };

  it('adds tasks to the queue and lists them', async () => {
    const box = sandbox();
    writeFileSync(
      join(box.repo, 'groups.yaml'),
      '- { title: Sign in, task: form }\n- { title: Sign out, task: button }\n',
    );
    const first = await aip(box, 'queue', 'add', 'feature', '--task', 'first task', '--json');
    expect(first.code).toBe(0);
    expect(JSON.parse(first.stdout)).toMatchObject({ status: 'stopped', parallel: 1 });
    await aip(box, 'queue', 'add', 'feature', '--groups', 'groups.yaml', '--title', 'Two groups');
    const list = await aip(box, 'queue', 'list');
    expect(list.stdout).toContain('Queue: stopped, parallel 1');
    expect(list.stdout).toContain('1.');
    expect(list.stdout).toContain('first task');
    expect(list.stdout).toContain('2 groups');
  });

  it('links a task to a parent run with --parent and unlinks it with --no-parent', async () => {
    const box = sandbox();
    const view = await fillQueue(box);
    const started = await aip(box, 'queue', 'run', view.items[0]!.id);
    expect(started.stdout).toContain('started');
    const runs = JSON.parse((await aip(box, 'run', 'list', '--json')).stdout) as {
      id: string;
      number: number;
    }[];
    const parent = runs[0]!;
    const added = await aip(
      box,
      'queue',
      'add',
      'feature',
      '--task',
      'follow-up',
      '--parent',
      `#${parent.number}`,
      '--json',
    );
    expect(added.code).toBe(0);
    const item = (
      JSON.parse(added.stdout) as {
        items: { id: string; task: string | null; tags: { name: string; task: unknown }[] }[];
      }
    ).items.find((entry) => entry.task === 'follow-up')!;
    expect(item.tags).toHaveLength(1);
    expect(item.tags[0]!.task).toEqual({ run: parent.id, number: parent.number });
    const label = `#${item.tags[0]!.name}→#${parent.number}`;
    expect((await aip(box, 'queue', 'list')).stdout).toContain(label);
    const edited = await aip(box, 'queue', 'edit', item.id, '--parent', parent.id);
    expect(edited.stdout).toContain(label);
    const removed = await aip(box, 'queue', 'edit', item.id, '--no-parent');
    expect(removed.code).toBe(0);
    const line = removed.stdout.split('\n').find((row) => row.includes('follow-up'));
    expect(line).toBeDefined();
    expect(line).not.toContain('→');
  });

  it('refuses an unknown parent and --parent together with --no-parent', async () => {
    const box = sandbox();
    const view = await fillQueue(box);
    const unknown = await aip(box, 'queue', 'add', 'feature', '--task', 'x', '--parent', 'nope');
    expect(unknown.code).not.toBe(0);
    expect(`${unknown.stdout}${unknown.stderr}`).toContain('unknown parent `nope`');
    const start = await aip(box, 'run', 'start', 'feature', '--task', 'x', '--parent', '9999');
    expect(start.code).not.toBe(0);
    expect(`${start.stdout}${start.stderr}`).toContain('unknown parent `9999`');
    const both = await aip(box, 'queue', 'edit', view.items[0]!.id, '--parent', '1', '--no-parent');
    expect(both.code).not.toBe(0);
    expect(`${both.stdout}${both.stderr}`).toContain(
      '--no-parent cannot be combined with --parent',
    );
    expect((await aip(box, 'queue', 'list', '--json')).stdout).toContain(view.items[0]!.id);
  });

  it('moves, edits and removes queue items', async () => {
    const box = sandbox();
    const view = await fillQueue(box);
    const moved = await aip(box, 'queue', 'move', view.items[2]!.id, '1', '--json');
    expect((JSON.parse(moved.stdout) as typeof view).items.map((item) => item.task)).toEqual([
      'third',
      'first task',
      null,
    ]);
    const edited = await aip(box, 'queue', 'edit', view.items[0]!.id, '--task', 'changed');
    expect(edited.stdout).toContain('changed');
    const removed = await aip(box, 'queue', 'remove', view.items[0]!.id, '--json');
    expect(JSON.parse(removed.stdout).items).toHaveLength(2);
  });

  it('refuses an unknown pipeline and both a task and groups', async () => {
    const box = sandbox();
    writeFileSync(join(box.repo, 'groups.yaml'), '- { title: Sign in, task: form }\n');
    const bad = await aip(box, 'queue', 'add', 'nope', '--task', 'x');
    expect(bad.code).not.toBe(0);
    expect(`${bad.stdout}${bad.stderr}`).toContain('unknown pipeline `nope`; known: feature');
    const both = await aip(
      box,
      'queue',
      'add',
      'feature',
      '--task',
      'x',
      '--groups',
      'groups.yaml',
    );
    expect(both.code).not.toBe(0);
  });

  it('runs an item now and pauses the queue', async () => {
    const box = sandbox();
    const view = await fillQueue(box);
    const now = await aip(box, 'queue', 'run', view.items[1]!.id);
    expect(now.stdout).toContain('started');
    const paused = await aip(box, 'queue', 'pause');
    expect(paused.stdout).toContain('Queue: stopped');
  });

  it('sets auto answer without touching autopilot', async () => {
    const box = sandbox();
    const on = await aip(box, 'queue', 'settings', '--auto-answer', 'on', '--json');
    expect(JSON.parse(on.stdout)).toMatchObject({ autoAnswer: true, autopilot: false });
    const wrong = await aip(box, 'queue', 'settings', '--auto-answer', 'yes');
    expect(wrong.code).toBe(1);
    expect(`${wrong.stdout}${wrong.stderr}`).toContain('--auto-answer must be on or off');
  });

  it('sets the autopilot from the terminal', async () => {
    const box = sandbox();
    const on = await aip(box, 'queue', 'settings', '--autopilot', 'on', '--json');
    expect(on.code).toBe(0);
    expect(JSON.parse(on.stdout)).toMatchObject({
      autopilot: true,
      skipFailed: false,
      parallel: 1,
      status: 'running',
    });
    const text = await aip(box, 'queue', 'settings', '--skip-failed', 'on', '--parallel', '2');
    expect(text.stdout).toContain('parallel 2');
    expect(text.stdout).toContain('autopilot on, auto answer off, skip failed on');
    const list = await aip(box, 'queue', 'list');
    expect(list.stdout).toContain('autopilot on, auto answer off, skip failed on');
    const off = await aip(box, 'queue', 'settings', '--autopilot', 'off', '--json');
    expect(JSON.parse(off.stdout)).toMatchObject({ autopilot: false, skipFailed: true });
  });

  it('refuses a wrong switch value and an empty call of queue settings', async () => {
    const box = sandbox();
    const wrong = await aip(box, 'queue', 'settings', '--autopilot', 'yes');
    expect(wrong.code).not.toBe(0);
    expect(`${wrong.stdout}${wrong.stderr}`).toContain('--autopilot must be on or off');
    const empty = await aip(box, 'queue', 'settings');
    expect(empty.code).not.toBe(0);
    expect(`${empty.stdout}${empty.stderr}`).toContain(
      'pass parallel, autopilot, autoAnswer, autopilotAnswer, skipFailed, onLimit or filter',
    );
    const view = await aip(box, 'queue', 'list', '--json');
    expect(JSON.parse(view.stdout)).toMatchObject({ autopilot: false, skipFailed: false });
  });

  it('sets the take filter from the terminal and clears one list', async () => {
    const box = sandbox();
    await aip(box, 'tag', 'add', 'auth');
    const set = await aip(
      box,
      'queue',
      'settings',
      '--filter-pipelines',
      'feature',
      '--filter-tags',
      'auth',
      '--json',
    );
    expect(set.code).toBe(0);
    const view = JSON.parse(set.stdout) as { filter: { pipelines: string[]; tags: string[] } };
    expect(view.filter.pipelines).toEqual(['feature']);
    expect(view.filter.tags).toHaveLength(1);
    const text = await aip(box, 'queue', 'list');
    expect(text.stdout).toContain('Filter: pipelines feature; tags auth');
    const cleared = await aip(box, 'queue', 'settings', '--filter-tags', '', '--json');
    expect(JSON.parse(cleared.stdout)).toMatchObject({
      filter: { pipelines: ['feature'], tags: [] },
    });
    const wrong = await aip(box, 'queue', 'settings', '--filter-pipelines', 'nope');
    expect(wrong.code).not.toBe(0);
    expect(`${wrong.stdout}${wrong.stderr}`).toContain('unknown pipeline `nope`');
  });

  it('sets the behaviour on a usage limit and refuses a wrong value', async () => {
    const box = sandbox();
    const wrong = await aip(box, 'queue', 'settings', '--on-limit', 'retry');
    expect(wrong.code).toBe(1);
    expect(`${wrong.stdout}${wrong.stderr}`).toContain('--on-limit must be wait or stop');
    const stop = await aip(box, 'queue', 'settings', '--on-limit', 'stop');
    expect(stop.code).toBe(0);
    expect(stop.stdout.split('\n')[0]).toMatch(/, on limit stop$/);
    const wait = await aip(box, 'queue', 'settings', '--on-limit', 'wait', '--json');
    expect(JSON.parse(wait.stdout)).toMatchObject({ onLimit: 'wait' });
  });

  it('returns a failed run to the queue', async () => {
    const box = sandbox();
    writeFileSync(
      join(box.repo, '..', 'script.json'),
      JSON.stringify({ code: [{ noReport: true }, {}] }),
    );
    expect((await aip(box, 'queue', 'add', 'feature', '--task', 'work')).code).toBe(0);
    await aip(box, 'queue', 'start');
    const run = await waitValue('the queue to stop on a problem', async () => {
      const view = JSON.parse((await aip(box, 'queue', 'list', '--json')).stdout) as {
        stop: { kind: string; run?: string } | null;
      };
      return view.stop?.kind === 'problem' ? view.stop.run || null : null;
    });
    const returned = await aip(box, 'queue', 'return', run);
    expect(returned.code).toBe(0);
    expect(returned.stdout).toContain(`returns ${run}`);
    const listed = await aip(box, 'run', 'list');
    expect(listed.stdout).toContain('queued');
    expect(listed.stdout).toMatch(/queued\s+feature/);
    expect((await aip(box, 'run', 'show', run)).stdout).toContain('· queued ·');
    const json = JSON.parse((await aip(box, 'run', 'show', run, '--json')).stdout) as {
      run?: { state: string; queueItem: string | null };
      state?: string;
      queueItem?: string | null;
    };
    const shown = json.run ?? json;
    expect(shown.state).toBe('queued');
    expect(shown.queueItem).toEqual(expect.any(String));
    const again = await aip(box, 'queue', 'return', run);
    expect(again.code).toBe(1);
    expect(`${again.stdout}${again.stderr}`).toContain('run is already in the queue');
  });

  it('pauses a running run and refuses a finished one', async () => {
    const box = sandbox();
    const gate = join(box.repo, '..', 'gate');
    writeFileSync(
      join(box.repo, '..', 'script.json'),
      JSON.stringify({ code: [{ waitFor: gate }, { waitFor: gate }] }),
    );
    expect((await aip(box, 'queue', 'add', 'feature', '--task', 'work')).code).toBe(0);
    expect((await aip(box, 'queue', 'add', 'feature', '--task', 'second')).code).toBe(0);
    await aip(box, 'queue', 'start');
    const run = await waitValue('a run in the queue', async () => {
      const view = JSON.parse((await aip(box, 'queue', 'list', '--json')).stdout) as {
        runs: { id: string }[];
      };
      return view.runs[0]?.id;
    });
    const paused = await aip(box, 'run', 'pause', run);
    expect(paused.code).toBe(0);
    expect(paused.stdout).toContain(`paused ${run}`);
    expect((await aip(box, 'run', 'list')).stdout).toMatch(/paused\s+feature/);
    const again = await aip(box, 'run', 'pause', run);
    expect(again.code).toBe(1);
    expect(`${again.stdout}${again.stderr}`).toContain('run is already paused');
    writeFileSync(gate, '');
  });

  it('refuses to pause a finished run', async () => {
    const box = sandbox();
    const started = JSON.parse(
      (await aip(box, 'run', 'start', 'feature', '--task', 'work', '--json')).stdout,
    ) as { run: { runId: string } };
    const id = started.run.runId;
    await waitUntil('the run to finish', async () =>
      (await aip(box, 'run', 'show', id)).stdout.includes('· finished ·'),
    );
    const refused = await aip(box, 'run', 'pause', id);
    expect(refused.code).toBe(1);
    expect(`${refused.stdout}${refused.stderr}`).toContain('run has nothing to pause');
  });

  it('removes a skipped run from the skipped list', async () => {
    const box = sandbox();
    writeFileSync(
      join(box.repo, '..', 'script.json'),
      JSON.stringify({ code: [{ noReport: true }, {}] }),
    );
    await aip(box, 'queue', 'settings', '--skip-failed', 'on');
    expect((await aip(box, 'queue', 'add', 'feature', '--task', 'work')).code).toBe(0);
    await aip(box, 'queue', 'start');
    const run = await waitValue('a skipped run', async () => {
      const view = JSON.parse((await aip(box, 'queue', 'list', '--json')).stdout) as {
        skipped: { id: string }[];
      };
      return view.skipped[0]?.id;
    });
    expect(run).not.toBe('');
    const dismissed = await aip(box, 'queue', 'dismiss', run, '--json');
    expect(dismissed.code).toBe(0);
    expect(JSON.parse(dismissed.stdout)).toMatchObject({ skipped: [] });
    const listed = JSON.parse((await aip(box, 'queue', 'list', '--json')).stdout) as {
      skipped: unknown[];
    };
    expect(listed.skipped).toEqual([]);
    const again = await aip(box, 'queue', 'dismiss', run);
    expect(again.code).toBe(1);
    expect(`${again.stdout}${again.stderr}`).toContain('run is not in the skipped list');
  });

  it('sets automatic delivery of a run and of queued tasks from flags', async () => {
    const box = sandbox();
    const run = JSON.parse(
      (await aip(box, 'run', 'start', 'feature', '--no-auto-deliver', '--task', 'x', '--json'))
        .stdout,
    ) as { run: { runId: string } };
    expect((await aip(box, 'run', 'show', run.run.runId)).stdout).toContain('manual delivery');
    const added = JSON.parse(
      (await aip(box, 'queue', 'add', 'feature', '--task', 'a', '--no-auto-deliver', '--json'))
        .stdout,
    ) as { item: string; items: { autoDeliver: boolean | null }[] };
    expect(added.items[0]?.autoDeliver).toBe(false);
    await aip(box, 'queue', 'add', 'feature', '--task', 'b', '--auto-deliver');
    const waiting = JSON.parse(
      (await aip(box, 'queue', 'add', 'feature', '--task', 'c', '--no-auto-deliver', '--json'))
        .stdout,
    ) as { item: string };
    expect((await aip(box, 'queue', 'list')).stdout).toMatch(/auto delivery[\s\S]*manual delivery/);
    const reset = JSON.parse(
      (await aip(box, 'queue', 'edit', waiting.item, '--default-auto-deliver', '--json')).stdout,
    ) as { items: { id: string; autoDeliver: boolean | null }[] };
    expect(reset.items.find((entry) => entry.id === waiting.item)?.autoDeliver).toBeNull();
    const both = await aip(
      box,
      'queue',
      'edit',
      waiting.item,
      '--auto-deliver',
      '--default-auto-deliver',
    );
    expect(both.code).not.toBe(0);
    expect(both.stderr).toContain('--default-auto-deliver');
  });

  it('sets the delivery mode of queued tasks from flags and checks it before the call', async () => {
    const box = sandbox();
    const added = JSON.parse(
      (
        await aip(
          box,
          'queue',
          'add',
          'feature',
          '--task',
          'a',
          '--delivery-mode',
          'commit',
          '--json',
        )
      ).stdout,
    ) as { item: string; items: { deliveryMode: string | null }[] };
    expect(added.items[0]?.deliveryMode).toBe('commit');
    expect((await aip(box, 'queue', 'list')).stdout).toContain('delivery: commit');
    const wrong = await aip(
      box,
      'queue',
      'add',
      'feature',
      '--task',
      'b',
      '--delivery-mode',
      'tar',
    );
    expect(wrong.code).not.toBe(0);
    expect(wrong.stderr).toContain('--delivery-mode must be one of: worktree, commit, branch');
    const edited = JSON.parse(
      (await aip(box, 'queue', 'edit', added.item, '--delivery-mode', 'branch', '--json')).stdout,
    ) as { items: { deliveryMode: string | null }[] };
    expect(edited.items[0]?.deliveryMode).toBe('branch');
    const reset = JSON.parse(
      (await aip(box, 'queue', 'edit', added.item, '--default-delivery-mode', '--json')).stdout,
    ) as { items: { deliveryMode: string | null }[] };
    expect(reset.items[0]?.deliveryMode).toBeNull();
    const both = await aip(
      box,
      'queue',
      'edit',
      added.item,
      '--delivery-mode',
      'commit',
      '--default-delivery-mode',
    );
    expect(both.code).not.toBe(0);
    expect(both.stderr).toContain('--default-delivery-mode');
    const run = JSON.parse(
      (
        await aip(
          box,
          'run',
          'start',
          'feature',
          '--delivery-mode',
          'branch',
          '--task',
          'x',
          '--json',
        )
      ).stdout,
    ) as { item: string };
    expect(run.item).toBeTruthy();
  });

  it('sets and resets the autopilot answer from flags', async () => {
    const box = sandbox();
    const set = JSON.parse(
      (await aip(box, 'queue', 'settings', '--autopilot-answer', 'Agreed', '--json')).stdout,
    ) as { autopilotAnswer: string | null };
    expect(set.autopilotAnswer).toBe('Agreed');
    expect((await aip(box, 'queue', 'list')).stdout).toContain('Autopilot answer: Agreed');
    const reset = JSON.parse(
      (await aip(box, 'queue', 'settings', '--default-autopilot-answer', '--json')).stdout,
    ) as { autopilotAnswer: string | null };
    expect(reset.autopilotAnswer).toBeNull();
    const both = await aip(
      box,
      'queue',
      'settings',
      '--autopilot-answer',
      'x',
      '--default-autopilot-answer',
    );
    expect(both.code).not.toBe(0);
    expect(both.stderr).toContain('--default-autopilot-answer');
  });

  it('rejects a wrong parallel limit and starts the queue', async () => {
    const box = sandbox();
    await aip(box, 'queue', 'add', 'feature', '--task', 'first');
    const wrong = await aip(box, 'queue', 'start', '--parallel', '0');
    expect(wrong.code).not.toBe(0);
    const started = await aip(box, 'queue', 'start', '--parallel', '2', '--json');
    expect(JSON.parse(started.stdout)).toMatchObject({ status: 'running', parallel: 2 });
  });

  it('changes parallel of a running queue at once and rejects 0', async () => {
    const box = sandbox();
    // Both runs stay in their step, so the places they hold do not depend on agent speed.
    writeFileSync(
      join(box.repo, '..', 'script.json'),
      JSON.stringify({ code: [{ waitFor: join(box.repo, '..', 'never') }] }),
    );
    await aip(box, 'queue', 'add', 'feature', '--task', 'first');
    await aip(box, 'queue', 'start');
    await aip(box, 'queue', 'add', 'feature', '--task', 'second');
    const raised = await aip(box, 'queue', 'parallel', '2');
    expect(raised.code).toBe(0);
    expect(raised.stdout).toContain('parallel 2 (2 of 2 places taken)');
    const wrong = await aip(box, 'queue', 'parallel', '0');
    expect(wrong.code).not.toBe(0);
    const view = JSON.parse((await aip(box, 'queue', 'list', '--json')).stdout) as {
      parallel: number;
    };
    expect(view.parallel).toBe(2);
  });

  it('queues `run start` behind busy places and freezes the last run for a task started now', async () => {
    const box = sandbox();
    writeFileSync(box.env.AIP_FAKE_SCRIPT!, JSON.stringify({ code: [{ hang: true }] }));
    const first = await aip(box, 'run', 'start', 'feature', '--task', 'first', '--json');
    expect(JSON.parse(first.stdout)).toMatchObject({ run: { runId: expect.any(String) } });
    const waiting = await aip(box, 'run', 'start', 'feature', '--task', 'second');
    expect(waiting.code).toBe(0);
    expect(waiting.stdout).toContain('queued at position 1');
    expect(waiting.stdout).toContain('1 of 1 places taken');
    const json = JSON.parse(
      (await aip(box, 'run', 'start', 'feature', '--task', 'third', '--json')).stdout,
    ) as { item: string; run: unknown; queue: { items: unknown[] } };
    expect(json.run).toBeNull();
    expect(json.item).toMatch(/^q/);
    expect(json.queue.items).toHaveLength(2);
    const listed = await aip(box, 'queue', 'list');
    expect(listed.stdout).toMatch(/added \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    const now = await aip(box, 'queue', 'run', json.item);
    expect(now.code).toBe(0);
    expect(now.stdout).toContain('1 of 1 places taken');
    expect((await aip(box, 'queue', 'list')).stdout).toMatch(/frozen \w+/);
  });

  it('serves the host MCP tools over stdio', async () => {
    const box = sandbox(MANUAL_CONFIG);
    const client = new Client({ name: 'test-host', version: '0' });
    try {
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [main, 'mcp'],
          cwd: box.repo,
          env: box.env as Record<string, string>,
        }),
      );
      const tools = (await client.listTools()).tools.map((tool) => tool.name).sort();
      expect(tools).toEqual([
        'swarm_answer',
        'swarm_apply',
        'swarm_cancel',
        'swarm_dashboard',
        'swarm_group',
        'swarm_improvement_decision_history',
        'swarm_improvement_decision_preview',
        'swarm_improvement_decision_request',
        'swarm_improvement_list',
        'swarm_improvement_settings_get',
        'swarm_improvement_settings_set',
        'swarm_improvement_show',
        'swarm_mark_delivered',
        'swarm_queue',
        'swarm_queue_add',
        'swarm_queue_dismiss',
        'swarm_queue_edit',
        'swarm_queue_parallel',
        'swarm_queue_pause',
        'swarm_queue_remove',
        'swarm_queue_return',
        'swarm_queue_run_now',
        'swarm_queue_settings',
        'swarm_queue_start',
        'swarm_retry',
        'swarm_run',
        'swarm_run_check_output',
        'swarm_run_observations',
        'swarm_run_operator',
        'swarm_run_pause',
        'swarm_run_provider',
        'swarm_run_variant',
        'swarm_skip_step',
        'swarm_status',
        'swarm_task_link',
        'swarm_task_unlink',
      ]);
      const added = await client.callTool({
        name: 'swarm_queue_add',
        arguments: { pipeline: 'feature', task: 'From Claude Code', title: 'From the queue' },
      });
      expect((added.content as { text: string }[])[0]!.text).toMatch(/Added item q\w+/);
      const raised = await client.callTool({
        name: 'swarm_queue_parallel',
        arguments: { parallel: 3 },
      });
      expect((raised.content as { text: string }[])[0]!.text).toContain('parallel 3');
      const listed = await client.callTool({ name: 'swarm_queue', arguments: {} });
      expect((listed.content as { text: string }[])[0]!.text).toContain('From the queue');
      const created = await client.callTool({
        name: 'swarm_run',
        arguments: { pipeline: 'feature', task: 'Add sign-in', title: 'Sign-in page' },
      });
      const text = (created.content as { text: string }[])[0]!.text;
      expect(text).toContain('started (refs/aip/');
      const runId = /Run #\d+ (\w+) started/.exec(text)?.[1] ?? '';
      const status = await client.callTool({ name: 'swarm_status', arguments: { run_id: runId } });
      expect((status.content as { text: string }[])[0]!.text).toMatch(
        new RegExp(`Run #\\d+ ${runId}`),
      );
      expect((status.content as { text: string }[])[0]!.text).toContain(
        'Title: Sign-in page (sign-in-page)',
      );
      expect((status.content as { text: string }[])[0]!.text).toContain('"topology"');
      expect((status.content as { text: string }[])[0]!.text).toContain('"onReject"');
      const wrong = await client.callTool({
        name: 'swarm_group',
        arguments: { run_id: runId, group: 'nope' },
      });
      await waitUntil('the run to finish', async () => {
        const status = await client.callTool({
          name: 'swarm_status',
          arguments: { run_id: runId },
        });
        return (status.content as { text: string }[])[0]!.text.includes('· finished ·');
      });
      let changes = '';
      await waitUntil('the changes of the group', async () => {
        const group = await client.callTool({
          name: 'swarm_group',
          arguments: { run_id: runId, group: 'sign-in-page' },
        });
        changes = (group.content as { text: string }[])[0]!.text;
        return changes.includes('Changes:');
      });
      expect(changes).toMatch(/Changes: \d+ files? \+\d+ −\d+/);
      expect(changes).toContain('"diff"');
      const apply = await client.callTool({ name: 'swarm_apply', arguments: { run_id: runId } });
      expect(apply.isError).toBeFalsy();
      expect((apply.content as { text: string }[])[0]!.text).toContain(': applied');
      expect(wrong.isError).toBe(true);
    } finally {
      await client.close();
    }
  });
});

describe('cli variants', () => {
  const VARIANT_CONFIG = `${MANUAL_CONFIG.trimEnd()}
`.replace(
    '        - { id: review, specialist: reviewer, on_reject: { goto: code, max_rounds: 2 } }\n',
    `        - { id: review, specialist: reviewer, on_reject: { goto: code, max_rounds: 2 } }
      variants:
        light: { skip: [review] }
`,
  );

  it('adds a task with a variant and marks it in the queue list', async () => {
    const box = sandbox(VARIANT_CONFIG);
    const added = await aip(
      box,
      'queue',
      'add',
      'feature',
      '--task',
      'Fix a typo',
      '--variant',
      'light',
    );
    expect(added.code).toBe(0);
    const list = await aip(box, 'queue', 'list');
    expect(list.stdout).toContain('variant: light');
    const json = JSON.parse((await aip(box, 'queue', 'list', '--json')).stdout) as {
      items: { variant: string; variantName: string }[];
    };
    expect(json.items[0]).toMatchObject({ variant: 'light', variantName: 'light' });
    const item = (json.items[0] as unknown as { id: string }).id;
    const edited = await aip(box, 'queue', 'edit', item, '--variant', 'default');
    expect(edited.code).toBe(0);
    expect((await aip(box, 'queue', 'list')).stdout).not.toContain('variant:');
  });

  it('fails with code 1 naming an unknown variant', async () => {
    const box = sandbox(VARIANT_CONFIG);
    const result = await aip(box, 'run', 'start', 'feature', '--task', 'x', '--variant', 'nope');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('unknown variant `nope` of pipeline `feature`');
    expect(result.stderr).toContain('known: default, light');
  });

  it('shows pipeline:variant in the run table', async () => {
    const box = sandbox(VARIANT_CONFIG);
    const started = await aip(
      box,
      'run',
      'start',
      'feature',
      '--task',
      'easy',
      '--variant',
      'light',
    );
    expect(started.code).toBe(0);
    const list = await waitValue('the run in the table', async () => {
      const result = await aip(box, 'run', 'list');
      return result.stdout.includes('feature:light') ? result : null;
    });
    expect(list.stdout).toContain('feature:light');
  });
});

describe('cli attachments', () => {
  const listed = async (box: ReturnType<typeof sandbox>) =>
    JSON.parse((await aip(box, 'queue', 'list', '--json')).stdout) as {
      items: { id: string; attachments: { fileName: string; size: number }[] }[];
    };

  it('attaches files by a path relative to the current directory, edits and lists them', async () => {
    const box = sandbox();
    writeFileSync(join(box.repo, 'shot.png'), 'png-bytes');
    writeFileSync(join(box.repo, 'log.txt'), 'log');
    const added = await aip(
      box,
      'queue',
      'add',
      'feature',
      '--task',
      'Fix',
      '--attach',
      'shot.png',
      '--attach',
      'log.txt',
    );
    expect(added.code).toBe(0);
    expect(added.stdout).toContain('attachments: 2');
    const { items } = await listed(box);
    expect(items[0]?.attachments).toMatchObject([
      { fileName: 'shot.png', size: 9 },
      { fileName: 'log.txt', size: 3 },
    ]);

    const edited = await aip(box, 'queue', 'edit', items[0]!.id, '--detach', 'log.txt');
    expect(edited.code).toBe(0);
    expect((await listed(box)).items[0]?.attachments.map((file) => file.fileName)).toEqual([
      'shot.png',
    ]);
    const bad = await aip(box, 'queue', 'edit', items[0]!.id, '--detach', 'nope.txt');
    expect(bad.code).not.toBe(0);
    expect(bad.stderr).toContain('no attachment');
    const missing = await aip(
      box,
      'queue',
      'add',
      'feature',
      '--task',
      'x',
      '--attach',
      'nope.png',
    );
    expect(missing.code).not.toBe(0);
  });

  it('shows the attachments in the details of a run started with --attach', async () => {
    const box = sandbox();
    writeFileSync(join(box.repo, 'shot.png'), 'png-bytes');
    const started = await aip(
      box,
      'run',
      'start',
      'feature',
      '--task',
      'Fix',
      '--attach',
      'shot.png',
      '--json',
    );
    expect(started.code).toBe(0);
    const { runId } = JSON.parse(started.stdout).run as { runId: string };
    const shown = await aip(box, 'run', 'show', runId);
    expect(shown.stdout).toContain('Attachments: shot.png (9 B)');
  });

  it('names the project of a predecessor from another project', async () => {
    const box = sandbox();
    const lib = join(dirname(box.repo), 'lib');
    copyTemplateRepo(lib, PIPELINE_CONFIG, { 'lib.ts': 'export const value = 1;\n' });
    await aip(box, 'repo', 'add', lib);
    const api = JSON.parse(
      (await aip(box, 'queue', 'add', 'feature', '--task', 'API', '--repo', lib, '--json')).stdout,
    ) as { item: string };
    await aip(box, 'queue', 'add', 'feature', '--task', 'client', '--after', api.item);
    const list = await aip(box, 'queue', 'list');
    expect(list.stdout).toContain(`after lib:${api.item} (waiting)`);
    const json = JSON.parse((await aip(box, 'queue', 'list', '--json')).stdout) as {
      items: { after: { repository: string }[] }[];
    };
    expect(json.items[0]!.after[0]!.repository).toBe(lib);
  });

  it('adds a task to two projects one after another with a shared tag', async () => {
    const box = sandbox();
    const lib = join(dirname(box.repo), 'lib');
    copyTemplateRepo(lib, PIPELINE_CONFIG, { 'lib.ts': 'export const value = 1;\n' });
    await aip(box, 'repo', 'add', lib);
    await aip(box, 'repo', 'add', box.repo);
    const added = await aip(
      box,
      'queue',
      'add',
      'feature',
      '--task',
      'Email field',
      '--repo',
      'lib',
      '--repo',
      box.repo,
      '--chain',
      '--tag-all',
      'email',
      '--note',
      'repo=Form in Settings.tsx',
    );
    expect(added.code).toBe(0);
    const lines = added.stdout.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^lib\s+q\S+\s+#1$/);
    expect(lines[1]).toMatch(/^repo\s+q\S+\s+#1$/);
    const queueOf = async (repo: string) =>
      JSON.parse((await aip(box, 'queue', 'list', '--repo', repo, '--json')).stdout) as {
        items: {
          id: string;
          task: string;
          tags: { name: string }[];
          after: { id: string; repository: string }[];
        }[];
      };
    const first = (await queueOf('lib')).items[0]!;
    const second = (await queueOf(box.repo)).items[0]!;
    expect(first.after).toEqual([]);
    expect(second.after.map((dependency) => dependency.id)).toEqual([first.id]);
    expect(second.after[0]!.repository).toBe(lib);
    expect(first.tags.map((tag) => tag.name)).toEqual(['email']);
    expect(second.tags.map((tag) => tag.name)).toEqual(['email']);
    expect(second.task).toBe('Email field\n\nForm in Settings.tsx');
    const json = await aip(
      box,
      'queue',
      'add',
      'feature',
      '--task',
      'more',
      '--repo',
      'lib',
      '--repo',
      box.repo,
      '--json',
    );
    expect(JSON.parse(json.stdout)).toHaveLength(2);
  });

  it('resolves the project of a note by a relative path like --repo', async () => {
    const box = sandbox();
    const lib = join(dirname(box.repo), 'lib');
    copyTemplateRepo(lib, PIPELINE_CONFIG, { 'lib.ts': 'export const value = 1;\n' });
    await aip(box, 'repo', 'add', lib);
    await aip(box, 'repo', 'add', box.repo);
    const added = await aip(
      box,
      'queue',
      'add',
      'feature',
      '--task',
      'Field',
      '--repo',
      '.',
      '--repo',
      '../lib',
      '--note',
      '../lib=for lib',
      '--note',
      '.=for repo',
    );
    expect(added.code).toBe(0);
    const taskOf = async (repo: string) =>
      (
        JSON.parse((await aip(box, 'queue', 'list', '--repo', repo, '--json')).stdout) as {
          items: { task: string }[];
        }
      ).items[0]!.task;
    expect(await taskOf(lib)).toBe('Field\n\nfor lib');
    expect(await taskOf(box.repo)).toBe('Field\n\nfor repo');
  });

  it('refuses the flags of several projects with one project', async () => {
    const box = sandbox();
    for (const flags of [['--chain'], ['--tag-all', 'x'], ['--note', 'repo=x']]) {
      const result = await aip(box, 'queue', 'add', 'feature', '--task', 'x', ...flags);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain('--tag-all, --chain and --note need several --repo');
    }
    expect((await aip(box, 'queue', 'list', '--json')).stdout).toContain('"items": []');
  });
});

describe('aip queue list --all', () => {
  const gitRepository = (name: string): string => {
    const repo = join(realpathSync(mkdtempSync(join(tmpdir(), 'aip-cli-all-'))), name);
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    return repo;
  };

  it('prints the queue of every enabled project under its heading, or a JSON array', async () => {
    const box = sandbox();
    await aip(box, 'queue', 'add', 'feature', '--task', 'work', '--title', 'API');
    expect((await aip(box, 'repo', 'edit', box.repo, '--name', 'zeta')).code).toBe(0);
    const lib = gitRepository('lib');
    await aip(box, 'repo', 'add', lib);
    const text = await aip(box, 'queue', 'list', '--all');
    expect(text.code).toBe(0);
    expect(text.stdout).toMatch(
      /lib \(lib\)\nQueue: stopped[\s\S]*\n\nzeta \(.+\)\nQueue: stopped[\s\S]*API/,
    );
    expect(text.stdout).toContain('No tasks waiting.');
    const json = await aip(box, 'queue', 'list', '--all', '--json');
    expect((JSON.parse(json.stdout) as { repository: string }[]).map((v) => v.repository)).toEqual([
      lib,
      box.repo,
    ]);
  });

  it('refuses an explicit --repo', async () => {
    const box = sandbox();
    const result = await aip(box, 'queue', 'list', '--all', '--repo', 'app');
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('--all cannot be combined with --repo');
  });

  it('says so when every project is disabled', async () => {
    const box = sandbox();
    await aip(box, 'queue', 'list');
    await aip(box, 'repo', 'edit', box.repo, '--disable');
    const result = await aip(box, 'queue', 'list', '--all');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('No enabled projects');
  });
});

describe('cli task links', () => {
  it('adds a task with --link, links and unlinks tasks and edits with --no-links', async () => {
    const box = sandbox();
    await aip(box, 'queue', 'add', 'feature', '--task', 'first', '--title', 'One');
    await aip(
      box,
      'queue',
      'add',
      'feature',
      '--task',
      'second',
      '--title',
      'Two',
      '--link',
      'related:1',
    );
    const view = async () =>
      JSON.parse((await aip(box, 'queue', 'list', '--json')).stdout) as {
        items: { id: string; links: { kind: string }[]; linkedBy: { kind: string }[] }[];
      };
    let queue = await view();
    expect(queue.items[1]!.links.map((link) => link.kind)).toEqual(['related']);
    expect(queue.items[0]!.links.map((link) => link.kind)).toEqual(['related']);
    expect((await aip(box, 'queue', 'list')).stdout).toContain('links: related #');

    const unlinked = await aip(box, 'queue', 'unlink', '2', 'related', '1');
    expect(unlinked.code).toBe(0);
    queue = await view();
    expect(queue.items[1]!.links).toEqual([]);

    const linked = await aip(box, 'queue', 'link', '2', 'duplicates', '1');
    expect(linked.code).toBe(0);
    expect(linked.stdout).toContain('Linked 2');
    queue = await view();
    expect(queue.items[0]!.linkedBy.map((link) => link.kind)).toEqual(['duplicates']);

    const edited = await aip(box, 'queue', 'edit', queue.items[1]!.id, '--no-links');
    expect(edited.code).toBe(0);
    queue = await view();
    expect(queue.items[1]!.links).toEqual([]);
  });

  it('refuses wrong flag combinations before the daemon is called', async () => {
    const box = sandbox();
    const both = await aip(
      box,
      'queue',
      'add',
      'feature',
      '--task',
      'x',
      '--link',
      'related:1',
      '--parent',
      '1',
    );
    expect(both.code).not.toBe(0);
    expect(both.stderr).toContain('--link cannot be combined with --after or --parent');
    const bad = await aip(box, 'queue', 'add', 'feature', '--task', 'x', '--link', 'oops');
    expect(bad.code).not.toBe(0);
    expect(bad.stderr).toContain('--link expects <kind>:<task>');
    const conflict = await aip(box, 'queue', 'edit', 'q1', '--no-links', '--link', 'related:1');
    expect(conflict.code).not.toBe(0);
    expect(conflict.stderr).toContain('--no-links cannot be combined with --link');
  });
});

const BLOCK = `  providers:
    anthropic: { name: Anthropic, access: [{ kind: cli, runtime: claude }] }
    zai: { name: Z.ai, access: [{ kind: cli, runtime: opencode, model_prefix: zai }] }
`;

describe('cli provider', () => {
  const TIER_CONFIG = `${MANUAL_CONFIG.trimEnd()}
`
    .replace(
      '  specialists:\n',
      `${BLOCK}  chains:
    coding:
      name: Coding
      mode: by_provider
      runtimes:
        - { provider: anthropic, runtime: claude, model: opus }
        - { provider: zai, runtime: opencode, model: zai/glm-5.3 }
  specialists:
`,
    )
    .replace('    coder: { name: Coder }', '    coder: { name: Coder, runtime_chain: coding }');

  it('adds a task with a provider, marks it, and resets it with --no-provider', async () => {
    const box = sandbox(TIER_CONFIG);
    const added = await aip(
      box,
      'queue',
      'add',
      'feature',
      '--task',
      'Fix a typo',
      '--provider',
      'zai',
    );
    expect(added.code).toBe(0);
    expect((await aip(box, 'queue', 'list')).stdout).toContain('provider: zai (Z.ai)');
    const json = JSON.parse((await aip(box, 'queue', 'list', '--json')).stdout) as {
      items: { id: string; provider: string | null }[];
    };
    expect(json.items[0]).toMatchObject({ provider: 'zai' });
    const item = json.items[0]!.id;
    const edited = await aip(box, 'queue', 'edit', item, '--provider', 'anthropic');
    expect(edited.code).toBe(0);
    expect((await aip(box, 'queue', 'list')).stdout).toContain('provider: anthropic (Anthropic)');
    const reset = await aip(box, 'queue', 'edit', item, '--no-provider');
    expect(reset.code).toBe(0);
    expect((await aip(box, 'queue', 'list')).stdout).not.toContain('provider:');
  });

  it('refuses --provider together with --no-provider', async () => {
    const box = sandbox(TIER_CONFIG);
    await aip(box, 'queue', 'add', 'feature', '--task', 'x');
    const json = JSON.parse((await aip(box, 'queue', 'list', '--json')).stdout) as {
      items: { id: string }[];
    };
    const result = await aip(
      box,
      'queue',
      'edit',
      json.items[0]!.id,
      '--provider',
      'zai',
      '--no-provider',
    );
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('--no-provider cannot be combined with --provider');
  });

  it('fails with code 1 naming an unknown provider and the known ones', async () => {
    const box = sandbox(TIER_CONFIG);
    const result = await aip(box, 'run', 'start', 'feature', '--task', 'x', '--provider', 'nope');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      'unknown provider `nope`; known: anthropic (Anthropic), zai (Z.ai)',
    );
  });

  it('switches the provider of a run, resets it with --none and refuses an unknown one', async () => {
    const box = sandbox(TIER_CONFIG);
    const started = await aip(
      box,
      'run',
      'start',
      'feature',
      '--task',
      'x',
      '--provider',
      'zai',
      '--json',
    );
    expect(started.code).toBe(0);
    const runId = await waitValue('the run id', async () => {
      const list = JSON.parse((await aip(box, 'run', 'list', '--json')).stdout) as {
        id: string;
      }[];
      return list[0]?.id ?? null;
    });
    const switched = await aip(box, 'run', 'provider', runId, 'anthropic', '--json');
    expect(switched.code).toBe(0);
    expect(JSON.parse(switched.stdout)).toMatchObject({ id: runId, provider: 'anthropic' });
    const reset = await aip(box, 'run', 'provider', runId, '--none', '--json');
    expect(reset.code).toBe(0);
    expect(JSON.parse(reset.stdout)).toMatchObject({ id: runId, provider: null });
    const unknown = await aip(box, 'run', 'provider', runId, 'nope');
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain(
      'unknown provider `nope`; known: anthropic (Anthropic), zai (Z.ai)',
    );
    const neither = await aip(box, 'run', 'provider', runId);
    expect(neither.code).not.toBe(0);
    expect(neither.stderr).toContain('name a <provider> or pass --none');
    const both = await aip(box, 'run', 'provider', runId, 'zai', '--none');
    expect(both.code).not.toBe(0);
    expect(both.stderr).toContain('--none cannot be combined with a <provider>');
  });
});
