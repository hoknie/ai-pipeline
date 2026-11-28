import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { QueueView, RunCreated } from '../../src/presentation/ipc/contract/index.ts';

import { copyTemplateRepo } from '../fixtures/template-repo.ts';

import { PIPELINE_CONFIG, startRun, type Harness } from './harness.ts';
import { queueOf, start } from './queue-harness.ts';

// Every test here sends its requests through the real worker MCP server (`aip mcp --worker`)
// with `realWorker: true`; the other daemon tests send the same requests straight to the socket.

const SPLIT_CONFIG = PIPELINE_CONFIG.replace(
  '    feature:\n      steps:',
  '    feature:\n      split: { specialist: coder, max_groups: 3 }\n      steps:',
);
const QUEUE_CONFIG = PIPELINE_CONFIG.replace(
  'coder: { name: Coder }',
  'coder: { name: Coder, queue: true }',
);

interface ToolResult {
  step: string;
  name: string;
  result: { isError?: boolean; content: { text: string }[] };
}

function toolResults(h: Harness): ToolResult[] {
  return readFileSync(join(h.fakeState, 'tools.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as ToolResult);
}

function workers(h: Harness): { step: string; group: string; via: string }[] {
  return readFileSync(join(h.fakeState, 'worker.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { step: string; group: string; via: string });
}

const textOf = (entry: ToolResult | undefined) => entry?.result.content[0]?.text ?? '';

describe('the worker MCP server through a real agent', () => {
  it('is only used when the agent asks for it', async () => {
    const h = await start(PIPELINE_CONFIG);
    h.script({ code: [{ realWorker: true }], review: [{}] });
    const created = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Login', task: 'login' }],
    })) as RunCreated;
    await h.waitFor(created.runId, (view) => view.finished);
    expect(workers(h)).toEqual([
      { step: 'code', group: 'Login', via: 'mcp' },
      { step: 'review', group: 'Login', via: 'direct' },
    ]);
  });

  it('swarm_split: the groups reach the daemon and the answer counts them', async () => {
    const h = await start(SPLIT_CONFIG);
    h.script({
      split: [
        {
          realWorker: true,
          toolCalls: [
            {
              name: 'swarm_split',
              arguments: { groups: [{ title: 'Sign in', task: 'sign in' }] },
            },
          ],
          split: [
            { title: 'Sign in', task: 'sign in' },
            { title: 'Sign out', task: 'sign out' },
          ],
        },
      ],
    });
    const created = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      task: 'sign in and sign out',
    })) as RunCreated;
    const final = await h.waitFor(created.runId, (view) => view.finished);
    // the second call replaced the first proposal
    expect(final.groups.map((group) => group.slug)).toEqual(['sign-in', 'sign-out']);
    expect(textOf(toolResults(h)[0])).toBe(
      'Recorded 1 group(s). Call swarm_report when you are done.',
    );
  });

  it('swarm_split: refuses an empty list of groups', async () => {
    const h = await start(SPLIT_CONFIG);
    h.script({
      split: [
        {
          realWorker: true,
          toolCalls: [{ name: 'swarm_split', arguments: { groups: [] } }],
          split: [{ title: 'Sign in', task: 'sign in' }],
        },
      ],
    });
    const created = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      task: 'sign in',
    })) as RunCreated;
    await h.waitFor(created.runId, (view) => view.finished);
    const [refused] = toolResults(h);
    expect(refused?.result.isError).toBe(true);
    expect(textOf(refused)).toMatch(/groups/);
  });

  it('swarm_queue_add: a task and groups reach the queue of the repository', async () => {
    const h = await start(QUEUE_CONFIG);
    h.script({
      code: [
        {
          realWorker: true,
          toolCalls: [
            { name: 'swarm_queue_add', arguments: { pipeline: 'feature', task: 'first' } },
            {
              name: 'swarm_queue_add',
              arguments: {
                pipeline: 'feature',
                groups: [{ title: 'Part', task: 'part' }],
                title: 'Second',
              },
            },
          ],
        },
      ],
    });
    const created = await startRun(h, { repository: h.repo, pipeline: 'feature', task: 'summary' });
    await h.call('queue_pause', { repository: h.repo });
    await h.waitFor(created.runId, (view) => view.finished);
    const results = toolResults(h);
    expect(results.map((entry) => entry.result.isError)).toEqual([undefined, undefined]);
    expect(textOf(results[0])).toMatch(/^Queued \S+ for pipeline feature\. It starts when/);
    const queue: QueueView = await queueOf(h);
    expect(queue.items.map((item) => item.title)).toEqual([null, 'Second']);
  });

  it('swarm_queue_add: refuses both a task and groups, and neither', async () => {
    const h = await start(QUEUE_CONFIG);
    h.script({
      code: [
        {
          realWorker: true,
          toolCalls: [
            {
              name: 'swarm_queue_add',
              arguments: {
                pipeline: 'feature',
                task: 'task',
                groups: [{ title: 'Part', task: 'part' }],
              },
            },
            { name: 'swarm_queue_add', arguments: { pipeline: 'feature' } },
          ],
        },
      ],
    });
    const created = await startRun(h, { repository: h.repo, pipeline: 'feature', task: 'summary' });
    await h.call('queue_pause', { repository: h.repo });
    await h.waitFor(created.runId, (view) => view.finished);
    const results = toolResults(h);
    expect(results.map((entry) => entry.result.isError)).toEqual([true, true]);
    expect(results.map(textOf)).toEqual([
      'pass either task or groups',
      'pass either task or groups',
    ]);
    expect((await queueOf(h)).items).toHaveLength(0);
  });

  it('swarm_queue_add: orders a task after the ids of earlier answers', async () => {
    const h = await start(QUEUE_CONFIG);
    h.script({
      code: [
        {
          realWorker: true,
          queueChain: [
            { pipeline: 'feature', task: 'first', title: 'First' },
            { pipeline: 'feature', task: 'second', title: 'Second', after: ['$prev'] },
          ],
        },
      ],
    });
    const created = await startRun(h, { repository: h.repo, pipeline: 'feature', task: 'summary' });
    await h.call('queue_pause', { repository: h.repo });
    await h.waitFor(created.runId, (view) => view.finished);
    const queue = await queueOf(h);
    const [first, second] = queue.items;
    expect(first?.title).toBe('First');
    expect(second?.title).toBe('Second');
    expect(second?.after.map((dependency) => dependency.id)).toEqual([first?.id]);
  });

  it('swarm_run_show: reads a run of the repository by id, number and link', async () => {
    const h = await start(PIPELINE_CONFIG);
    const implementation = {
      files: ['old.ts'],
      resolutions: [],
      checks: [{ command: 'npm test', result: 'passed', evidence: 'historical check evidence' }],
    };
    const review = {
      findings: [
        {
          id: 'OLD-1',
          severity: 'minor',
          file: 'old.ts',
          scenario: 'historical scenario',
          expected: 'historical expected behavior',
          evidence: 'historical evidence',
          origin: 'initial',
          reason: 'historical reason',
        },
      ],
      resolved: [],
    };
    h.script({ code: [{ implementation }], review: [{ review }] });
    const first = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Login', task: 'Fix password sign-in' }],
    })) as RunCreated;
    const done = await h.waitFor(first.runId, (view) => view.finished);
    const slug = done.groups[0]?.slug ?? '';
    h.script({
      'code@Reading': [
        {
          realWorker: true,
          toolCalls: [
            { name: 'swarm_run_show', arguments: { run: first.runId } },
            { name: 'swarm_run_show', arguments: { run: `#${done.number}`, group: slug } },
            {
              name: 'swarm_run_show',
              arguments: { run: `http://127.0.0.1:1/#runs/${first.runId}/${slug}/code?tab=log` },
            },
            { name: 'swarm_run_show', arguments: { run: '#9999' } },
          ],
        },
      ],
      review: [{}],
    });
    const second = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Reading', task: `Do it like in ${first.runId}` }],
    })) as RunCreated;
    await h.waitFor(second.runId, (view) => view.finished);
    const results = toolResults(h);
    expect(results.map((entry) => entry.result.isError)).toEqual([
      undefined,
      undefined,
      undefined,
      true,
    ]);
    const [overview, byNumber, byLink, unknown] = results.map(textOf);
    expect(overview).toContain(first.runId);
    expect(overview).toContain(`- ${slug} (Login): Fix password sign-in`);
    expect(byNumber).toContain(`Group ${slug} (Login)`);
    expect(byNumber).toContain('Task: Fix password sign-in');
    expect(byLink).toContain(`Group ${slug} (Login)`);
    for (const text of [byNumber, byLink]) {
      expect(text).toContain(JSON.stringify(implementation, null, 2));
      expect(text).toContain(JSON.stringify(review, null, 2));
    }
    expect(unknown).toBe('unknown task #9999 in this repository');
  });

  it('swarm_run_show: refuses a run of another repository without showing it', async () => {
    const h = await start(PIPELINE_CONFIG);
    const other = join(h.repo, '..', 'other');
    copyTemplateRepo(other, PIPELINE_CONFIG);
    h.script({ code: [{}], review: [{}] });
    const foreign = (await startRun(h, {
      repository: other,
      pipeline: 'feature',
      groups: [{ title: 'Secret', task: 'Secret task' }],
    })) as RunCreated;
    await h.waitFor(foreign.runId, (view) => view.finished);
    h.script({
      'code@Reading': [
        {
          realWorker: true,
          toolCalls: [{ name: 'swarm_run_show', arguments: { run: foreign.runId } }],
        },
      ],
      review: [{}],
    });
    const own = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Reading', task: 'read' }],
    })) as RunCreated;
    await h.waitFor(own.runId, (view) => view.finished);
    const [refused] = toolResults(h);
    expect(refused?.result.isError).toBe(true);
    expect(textOf(refused)).toBe(`run ${foreign.runId} belongs to another repository`);
    expect(textOf(refused)).not.toContain('Secret');
  });

  it('swarm_run_show: refuses a token of no running attempt', async () => {
    const h = await start(PIPELINE_CONFIG);
    await expect(h.call('worker_run_show', { token: 'nope', run: '#1' })).rejects.toThrow(
      'unknown or expired report token',
    );
  });
});
