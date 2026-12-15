import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DaemonUnavailable, IpcError, request } from '../../src/presentation/ipc/client/index.ts';
import {
  MESSAGE_TEXT_LIMIT,
  transcriptEntrySchema,
  parseRequest,
  requestSchema,
  streamEventSchema,
  webStartResultSchema,
  webStatusResultSchema,
  webStopResultSchema,
} from '../../src/presentation/ipc/contract/index.ts';

describe('requests', () => {
  it('parses a group_spec request and rejects one without a group', () => {
    const parse = (params: object) =>
      requestSchema.safeParse({ method: 'group_spec', params }).success;
    expect(parse({ runId: 'r', group: 'g' })).toBe(true);
    expect(parse({ runId: 'r' })).toBe(false);
  });

  it('takes a message to a running attempt with a non-empty, bounded text', () => {
    const parse = (params: object) =>
      requestSchema.safeParse({ method: 'message', params }).success;
    const target = { runId: 'r', group: 'g', seq: 1, text: 'hello' };
    expect(parse(target)).toBe(true);
    expect(parse({ ...target, text: '   ' })).toBe(false);
    expect(parse({ ...target, text: 'x'.repeat(MESSAGE_TEXT_LIMIT) })).toBe(true);
    expect(parse({ ...target, text: 'x'.repeat(MESSAGE_TEXT_LIMIT + 1) })).toBe(false);
    expect(parse({ ...target, seq: 0 })).toBe(false);
    expect(parse({ runId: 'r', group: 'g', text: 'x' })).toBe(false);
  });

  it('accepts transcript entries without a time, with null and with a number', () => {
    const parse = (entry: object) => transcriptEntrySchema.safeParse(entry).success;
    expect(parse({ kind: 'text', text: 'a' })).toBe(true);
    expect(parse({ kind: 'text', text: 'a', at: null })).toBe(true);
    expect(parse({ kind: 'text', text: 'a', at: 1_700_000_000_000 })).toBe(true);
    expect(parse({ kind: 'tool_result', id: null, text: 'a', error: false, at: 5 })).toBe(true);
    expect(parse({ kind: 'text', text: 'a', at: 'now' })).toBe(false);
  });

  it('takes an optional refreshConfig flag on a retry', () => {
    const target = { runId: 'r', group: 'g' };
    const parse = (params: object) => requestSchema.safeParse({ method: 'retry', params }).success;
    expect(parse(target)).toBe(true);
    expect(parse({ ...target, refreshConfig: true })).toBe(true);
    expect(parse({ ...target, refreshConfig: 'yes' })).toBe(false);
  });

  it('preserves explicit implementation continuation separately from ordinary retry', () => {
    const target = { runId: 'r', group: 'g' };
    const parse = (params: object) => requestSchema.safeParse({ method: 'retry', params });
    expect(parse(target).data?.params).not.toHaveProperty('continueImplementation');
    expect(
      parse({ ...target, continueImplementation: true, attemptSeq: 7 }).data?.params,
    ).toMatchObject({ attemptSeq: 7 });
    for (const attemptSeq of [0, -1, 1.5, '7', null]) {
      expect(parse({ ...target, continueImplementation: true, attemptSeq }).success).toBe(false);
    }
    for (const continueImplementation of [true, false]) {
      expect(parse({ ...target, continueImplementation }).data?.params).toMatchObject({
        continueImplementation,
      });
    }
    for (const continueImplementation of ['yes', 1, null]) {
      expect(parse({ ...target, continueImplementation }).success).toBe(false);
    }
  });

  it('parses the file diff and run patch requests', () => {
    const parse = (method: string, params: object) =>
      requestSchema.safeParse({ method, params }).success;
    expect(parse('group_file_diff', { runId: 'r', group: 'g', path: 'a.ts' })).toBe(true);
    expect(parse('group_file_diff', { runId: 'r', group: 'g' })).toBe(false);
    expect(parse('group_file_diff', { runId: 'r', group: 'g', path: '' })).toBe(false);
    expect(parse('run_patch', { runId: 'r' })).toBe(true);
    expect(parse('run_patch', {})).toBe(false);
  });

  it('parses a pause request with an optional repository', () => {
    const parse = (params: object) =>
      requestSchema.safeParse({ method: 'run_pause', params }).success;
    expect(parse({ runId: 'r' })).toBe(true);
    expect(parse({ runId: 'r', repository: '/repo' })).toBe(true);
    expect(parse({})).toBe(false);
  });

  it('parses a valid request and survives a round trip', () => {
    const line = JSON.stringify({
      id: 7,
      method: 'answer',
      params: { runId: 'r', group: 'g', answer: 'yes' },
    });
    const parsed = parseRequest(line);
    expect(parsed).toEqual({
      id: 7,
      request: { method: 'answer', params: { runId: 'r', group: 'g', answer: 'yes' } },
    });
    if ('request' in parsed)
      expect(requestSchema.parse(JSON.parse(JSON.stringify(parsed.request)))).toEqual(
        parsed.request,
      );
  });

  it('rejects unknown methods, invalid JSON and bad parameters with the request id', () => {
    expect(parseRequest('{')).toEqual({
      id: -1,
      error: 'request is not valid JSON',
      code: 'invalid_json',
    });
    expect(parseRequest(JSON.stringify({ id: 3, method: 'explode', params: {} }))).toMatchObject({
      id: 3,
    });
    expect('error' in parseRequest(JSON.stringify({ id: 3, method: 'explode', params: {} }))).toBe(
      true,
    );
    const report = parseRequest(
      JSON.stringify({
        id: 4,
        method: 'report',
        params: { token: 't', verdict: 'maybe', summary: 's' },
      }),
    );
    // The refusal is a fixed text: it names neither the field nor the value.
    expect(report).toEqual({ id: 4, error: 'invalid parameters', code: 'invalid_params' });
  });

  it('names the rule a schema states itself, and nothing of the request', () => {
    const secret = 'sk-control-secret';
    const empty = parseRequest(
      JSON.stringify({ id: 6, method: 'queue_settings', params: { repository: secret } }),
    );
    expect(empty).toEqual({
      id: 6,
      error: 'pass parallel, autopilot, autoAnswer, autopilotAnswer, skipFailed, onLimit or filter',
      code: 'invalid_params',
    });
    const both = parseRequest(
      JSON.stringify({
        id: 7,
        method: 'queue_add',
        params: { repository: '/r', pipeline: 'feature', task: secret, groups: [] },
      }),
    );
    expect(JSON.stringify(both)).not.toContain(secret);
    // a wrong type and an unknown key get the text zod would word: the fixed one is sent
    for (const params of [
      { repository: '/r', parallel: secret },
      { repository: '/r', filter: { [secret]: 1 } },
    ]) {
      const refused = parseRequest(JSON.stringify({ id: 8, method: 'queue_settings', params }));
      expect(refused).toEqual({ id: 8, error: 'invalid parameters', code: 'invalid_params' });
    }
    // a method that is not known never gets a rule
    const unknown = parseRequest(JSON.stringify({ id: 9, method: secret, params: {} }));
    expect(unknown).toEqual({ id: 9, error: 'unknown method', code: 'unknown_method' });
  });

  it('accepts structured questions in a report and rejects too many', () => {
    const request = (questions: unknown) =>
      parseRequest(
        JSON.stringify({
          id: 5,
          method: 'report',
          params: { token: 't', verdict: 'needs_human', summary: 's', questions },
        }),
      );
    expect(request([{ text: 'q', options: ['a'], recommendation: 'a' }])).toMatchObject({
      request: {
        method: 'report',
        params: { questions: [{ text: 'q', options: ['a'], recommendation: 'a' }] },
      },
    });
    expect('error' in request(Array.from({ length: 11 }, () => ({ text: 'q' })))).toBe(true);
    expect('error' in request([{ text: '' }])).toBe(true);
  });

  it('requires exactly one of task and groups for run', () => {
    const run = (params: Record<string, unknown>) =>
      parseRequest(
        JSON.stringify({
          id: 1,
          method: 'run',
          params: { repository: '/r', pipeline: 'f', ...params },
        }),
      );
    expect('request' in run({ task: 'x' })).toBe(true);
    expect('request' in run({ groups: [{ title: 'a', task: 'b' }] })).toBe(true);
    expect('error' in run({})).toBe(true);
    expect('error' in run({ task: 'x', groups: [{ title: 'a', task: 'b' }] })).toBe(true);
  });
});

describe('artifact requests', () => {
  const parse = (method: string, params: object) =>
    requestSchema.safeParse({ method, params }).success;

  it('takes content or a path, never both and never neither', () => {
    const base = { token: 't', fileName: 'report.md' };
    expect(parse('artifact_publish', { ...base, content: '# x' })).toBe(true);
    expect(parse('artifact_publish', { ...base, path: 'out/report.md', title: 'Summary' })).toBe(
      true,
    );
    expect(parse('artifact_publish', base)).toBe(false);
    expect(parse('artifact_publish', { ...base, content: 'x', path: 'a' })).toBe(false);
  });

  it('refuses a too long content, a path in the name and a missing token', () => {
    const base = { token: 't', fileName: 'report.md' };
    expect(parse('artifact_publish', { ...base, content: 'x'.repeat(1024 * 1024) })).toBe(true);
    expect(parse('artifact_publish', { ...base, content: 'x'.repeat(1024 * 1024 + 1) })).toBe(
      false,
    );
    expect(parse('artifact_publish', { ...base, fileName: '../x.md', content: 'x' })).toBe(false);
    expect(parse('artifact_publish', { ...base, fileName: 'a/x.md', content: 'x' })).toBe(false);
    expect(parse('artifact_publish', { fileName: 'a.md', content: 'x' })).toBe(false);
    expect(parse('artifact_publish', { ...base, title: ' ', content: 'x' })).toBe(false);
  });

  it('parses the list and the content requests', () => {
    expect(parse('group_artifacts', { runId: 'r', group: 'g' })).toBe(true);
    expect(parse('group_artifacts', { runId: 'r' })).toBe(false);
    expect(parse('artifact', { runId: 'r', group: 'g', id: 'a' })).toBe(true);
    expect(parse('artifact', { runId: 'r', group: 'g' })).toBe(false);
  });
});

describe('client', () => {
  function server(answer: (line: string) => string): string {
    const path = join(mkdtempSync(join(tmpdir(), 'aip-ipc-')), 's.sock');
    const listener = createServer((socket) => {
      socket.setEncoding('utf8');
      socket.on('data', (data: string) => socket.end(`${answer(data.trim())}\n`));
    });
    listener.listen(path);
    listener.unref();
    return path;
  }

  it('returns the result of a successful response', async () => {
    const path = server((line) =>
      JSON.stringify({ id: JSON.parse(line).id, ok: true, result: { pong: true } }),
    );
    expect(await request(path, 'ping', {})).toEqual({ pong: true });
  });

  it('raises the daemon error', async () => {
    const path = server((line) =>
      JSON.stringify({ id: JSON.parse(line).id, ok: false, error: 'unknown run' }),
    );
    await expect(request(path, 'status', { runId: 'x' })).rejects.toThrow(IpcError);
  });

  it('reports an unreachable daemon', async () => {
    await expect(request('/nonexistent/aip.sock', 'ping', {})).rejects.toThrow(DaemonUnavailable);
  });
});

describe('stream events', () => {
  it('parses snapshots and run events and rejects anything else', async () => {
    const { streamEventSchema } = await import('../../src/presentation/ipc/contract/index.ts');
    expect(streamEventSchema.parse({ event: 'snapshot', seq: 1, runs: [{ id: 'r' }] }).event).toBe(
      'snapshot',
    );
    expect(
      streamEventSchema.parse({ event: 'run', seq: 2, run: { id: 'r', extra: 1 } }).event,
    ).toBe('run');
    expect(streamEventSchema.safeParse({ event: 'tick', seq: 3 }).success).toBe(false);
    expect(
      streamEventSchema.parse({ event: 'processes', seq: 4, processes: [{ pid: 7, name: 'sh' }] }),
    ).toMatchObject({ event: 'processes', processes: [{ pid: 7 }] });
    expect(streamEventSchema.parse({ event: 'processes', seq: 5, error: 'no ps' })).toMatchObject({
      error: 'no ps',
    });
    expect(streamEventSchema.safeParse({ event: 'processes', processes: [] }).success).toBe(false);
    expect(streamEventSchema.safeParse({ event: 'run', seq: 'x', run: { id: 'r' } }).success).toBe(
      false,
    );
    expect(parseRequest(JSON.stringify({ id: 1, method: 'subscribe' }))).toMatchObject({
      request: { method: 'subscribe' },
    });
  });
});

describe('queue requests', () => {
  const parse = (method: string, params: Record<string, unknown>) =>
    parseRequest(JSON.stringify({ id: 1, method, params }));
  const ok = (method: string, params: Record<string, unknown>) =>
    expect('request' in parse(method, params)).toBe(true);
  const bad = (method: string, params: Record<string, unknown>) =>
    expect('error' in parse(method, params)).toBe(true);

  it('accepts a task or groups', () => {
    ok('queue', { repository: '/r' });
    ok('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', title: 'Login' });
    ok('queue_add', { repository: '/r', pipeline: 'feature', groups: [{ title: 'a', task: 'b' }] });
    ok('queue_edit', { repository: '/r', item: 'q1', position: 2, title: null });
    ok('queue_remove', { repository: '/r', item: 'q1' });
    ok('queue_start', { repository: '/r' });
    ok('run_pause', { runId: 'r1' });
    ok('run_pause', { runId: 'r1', repository: '/r' });
    bad('run_pause', { runId: '' });
    ok('queue_dismiss', { runId: 'r1' });
    ok('queue_dismiss', { runId: 'r1', repository: '/r' });
    bad('queue_dismiss', { runId: '' });
    ok('queue_start', { repository: '/r', parallel: 20 });
    ok('queue_pause', { repository: '/r' });
    ok('queue_settings', { repository: '/r', parallel: 2 });
    ok('queue_settings', { repository: '/r', skipFailed: true });
    ok('queue_settings', { repository: '/r', autopilot: false, skipFailed: false, parallel: 1 });
    ok('queue_run_now', { repository: '/r', item: 'q1' });
  });

  it('requires at least one setting and checks their types', () => {
    bad('queue_settings', { repository: '/r' });
    bad('queue_settings', { repository: '/r', parallel: 0 });
    bad('queue_settings', { repository: '/r', parallel: 21 });
    bad('queue_settings', { repository: '/r', autopilot: 'on' });
    bad('queue_settings', { repository: '/r', skipFailed: 1 });
    const error = parse('queue_settings', { repository: '/r' });
    expect(error).toMatchObject({ code: 'invalid_params' });
  });

  it('takes parent as a task number or a non-empty string, null only on edit', () => {
    ok('run', { repository: '/r', pipeline: 'feature', task: 'x', parent: 115 });
    ok('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', parent: '#115' });
    ok('queue_edit', { repository: '/r', item: 'q1', parent: 'r1' });
    ok('queue_edit', { repository: '/r', item: 'q1', parent: null });
    bad('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', parent: null });
    bad('run', { repository: '/r', pipeline: 'feature', task: 'x', parent: 0 });
    bad('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', parent: '' });
    bad('queue_edit', { repository: '/r', item: 'q1', parent: 1.5 });
  });

  it('takes a provider id on every request that makes a task, null for no provider', () => {
    ok('run', { repository: '/r', pipeline: 'feature', task: 'x', provider: 'zai' });
    ok('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', provider: 'zai' });
    ok('queue_add_projects', {
      repositories: ['/a', '/b'],
      pipeline: 'feature',
      task: 'x',
      provider: 'zai',
    });
    ok('worker_queue_add', { token: 't', pipeline: 'feature', task: 'x', provider: 'zai' });
    ok('queue_edit', { repository: '/r', item: 'q1', provider: 'zai' });
    ok('queue_edit', { repository: '/r', item: 'q1', provider: null });
    bad('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', provider: '' });
    ok('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', provider: null });
    ok('run', { repository: '/r', pipeline: 'feature', task: 'x', provider: null });
    ok('queue_add_projects', {
      repositories: ['/a', '/b'],
      pipeline: 'feature',
      task: 'x',
      provider: null,
    });
    ok('worker_queue_add', { token: 't', pipeline: 'feature', task: 'x', provider: null });
  });

  it('takes skip as a list of non-empty step ids', () => {
    ok('run', { repository: '/r', pipeline: 'feature', task: 'x', skip: ['qa'] });
    ok('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', skip: ['review', 'qa'] });
    ok('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', after: ['q1', 'r1'] });
    ok('queue_edit', { repository: '/r', item: 'q1', after: [] });
    ok('run', { repository: '/r', pipeline: 'feature', task: 'x', after: ['q1'] });
    ok('worker_queue_add', { token: 't', pipeline: 'feature', task: 'x', after: ['q1'] });
    bad('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', after: [''] });
    bad('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', after: 'q1' });
    bad('worker_queue_add', { token: 't', pipeline: 'feature', task: 'x', after: [''] });
    ok('worker_queue_add', { token: 't', pipeline: 'feature', task: 'x', skip: ['qa'] });
    ok('queue_edit', { repository: '/r', item: 'q1', skip: [] });
    bad('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', skip: [''] });
    bad('queue_edit', { repository: '/r', item: 'q1', skip: 'qa' });
  });

  it('takes autoDeliver as a boolean, and null only when editing', () => {
    ok('run', { repository: '/r', pipeline: 'feature', task: 'x', autoDeliver: false });
    ok('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', autoDeliver: true });
    ok('worker_queue_add', { token: 't', pipeline: 'feature', task: 'x', autoDeliver: false });
    ok('queue_edit', { repository: '/r', item: 'q1', autoDeliver: null });
    ok('queue_edit', { repository: '/r', item: 'q1', autoDeliver: false });
    bad('run', { repository: '/r', pipeline: 'feature', task: 'x', autoDeliver: 'no' });
    bad('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', autoDeliver: null });
    bad('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', autoDeliver: 1 });
    bad('worker_queue_add', { token: 't', pipeline: 'feature', task: 'x', autoDeliver: null });
    bad('queue_edit', { repository: '/r', item: 'q1', autoDeliver: 'yes' });
  });

  it('takes a delivery mode of a task, and null only when editing', () => {
    ok('run', { repository: '/r', pipeline: 'feature', task: 'x', deliveryMode: 'commit' });
    ok('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', deliveryMode: 'branch' });
    ok('worker_queue_add', {
      token: 't',
      pipeline: 'feature',
      task: 'x',
      deliveryMode: 'worktree',
    });
    ok('queue_edit', { repository: '/r', item: 'q1', deliveryMode: null });
    bad('run', { repository: '/r', pipeline: 'feature', task: 'x', deliveryMode: 'patch' });
    bad('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', deliveryMode: null });
    bad('queue_edit', { repository: '/r', item: 'q1', deliveryMode: true });
  });

  it('takes autoAnswer as a boolean', () => {
    ok('queue_settings', { repository: '/r', autoAnswer: true });
    bad('queue_settings', { repository: '/r', autoAnswer: 'on' });
  });

  it('takes the text of the autopilot answer, and null to reset it', () => {
    ok('queue_settings', { repository: '/r', autopilotAnswer: 'Agreed' });
    ok('queue_settings', { repository: '/r', autopilotAnswer: null });
    bad('queue_settings', { repository: '/r', autopilotAnswer: '  ' });
    bad('queue_settings', { repository: '/r', autopilotAnswer: 'x'.repeat(2001) });
  });

  it('takes a setting of the catalog with a value of any kind', () => {
    ok('config_setting', {
      repository: '/r',
      path: 'delivery.mode',
      value: 'commit',
      revision: null,
    });
    ok('config_setting', { repository: '/r', path: 'delivery.mode', value: null, revision: 'x' });
    ok('config_setting', { repository: '/r', path: 'max', value: 4, revision: null });
    ok('config_setting', {
      repository: '/r',
      path: 'workspace.include',
      value: ['a'],
      revision: null,
    });
    ok('config_setting', {
      repository: '/r',
      path: 'runtimes.claude.env.KEY',
      value: 'v',
      revision: null,
    });
    bad('config_setting', { repository: '/r', path: 'delivery.mode', value: {}, revision: null });
  });

  it('takes a setting only from the catalog', () => {
    bad('config_setting', { repository: '/r', path: 'specialists.x', value: 'a', revision: null });
    bad('config_setting', {
      repository: '/r',
      path: 'runtimes.claude.env.1BAD',
      value: 'a',
      revision: null,
    });
  });

  it('parses config_settings and refuses an empty or unknown set', () => {
    ok('config_settings', {
      repository: '/r',
      values: { max: 4, 'delivery.auto': false },
      revision: null,
    });
    bad('config_settings', { repository: '/r', values: {}, revision: null });
    bad('config_settings', { repository: '/r', values: { nope: 1 }, revision: null });
    bad('config_settings', { repository: '/r', values: { max: 1 } });
  });

  it('parses config_mcp_server and refuses a name that is not a server name', () => {
    const value = { command: '/bin/graph', args: [], env: { TOKEN: null }, allSpecialists: true };
    ok('config_mcp_server', { repository: '/r', name: 'code-graph', value, revision: null });
    ok('config_mcp_server', { repository: '/r', name: 'graph', value: null, revision: 'x' });
    for (const name of ['../x', 'a/b', 'a b', 'aip', '']) {
      bad('config_mcp_server', { repository: '/r', name, value, revision: null });
    }
    bad('config_mcp_server', {
      repository: '/r',
      name: 'graph',
      value: { ...value, env: { '1BAD': 'x' } },
      revision: null,
    });
  });

  it('rejects both a task and groups, neither, an empty task and a long title', () => {
    bad('queue_add', {
      repository: '/r',
      pipeline: 'feature',
      task: 'x',
      groups: [{ title: 'a', task: 'b' }],
    });
    bad('queue_add', { repository: '/r', pipeline: 'feature' });
    bad('queue_add', { repository: '/r', pipeline: 'feature', task: '   ' });
    bad('queue_add', { repository: '/r', pipeline: 'feature', task: 'x', title: 'z'.repeat(61) });
    bad('queue_add', { repository: '/r', pipeline: 'feature', groups: [] });
    bad('queue_edit', {
      repository: '/r',
      item: 'q1',
      task: 'x',
      groups: [{ title: 'a', task: 'b' }],
    });
    bad('queue_edit', { repository: '/r', item: 'q1', position: 0 });
  });

  it('keeps parallel within 1 to 20', () => {
    bad('queue_start', { repository: '/r', parallel: 0 });
    bad('queue_start', { repository: '/r', parallel: 21 });
    bad('queue_settings', { repository: '/r', parallel: 1.5 });
    bad('queue_settings', { repository: '/r' });
    bad('queue', {});
  });
});

describe('config requests', () => {
  const write = {
    repository: '/repo',
    kind: 'specialist',
    id: 'coder',
    value: { name: 'C' },
    revision: null,
  };

  it('accepts a write of a new specialist and a delete with a revision', () => {
    expect(requestSchema.safeParse({ method: 'config_write', params: write }).success).toBe(true);
    expect(
      requestSchema.safeParse({
        method: 'config_delete',
        params: { repository: '/repo', kind: 'specialist', id: 'coder', revision: 'abc' },
      }).success,
    ).toBe(true);
  });

  it('rejects an id that is not a slug', () => {
    for (const id of ['../settings', 'Coder', '', 'a'.repeat(40)]) {
      expect(
        requestSchema.safeParse({ method: 'config_write', params: { ...write, id } }).success,
      ).toBe(false);
    }
  });

  it('requires the revision of a delete and a value of a write', () => {
    expect(
      requestSchema.safeParse({
        method: 'config_delete',
        params: { repository: '/repo', kind: 'specialist', id: 'coder' },
      }).success,
    ).toBe(false);
    const { value: _value, ...withoutValue } = write;
    expect(requestSchema.safeParse({ method: 'config_write', params: withoutValue }).success).toBe(
      false,
    );
    expect(
      requestSchema.safeParse({ method: 'config_write', params: { ...write, revision: undefined } })
        .success,
    ).toBe(false);
  });
});

describe('pipeline config requests', () => {
  it('accepts a pipeline write and a preview', () => {
    const base = { repository: '/repo', kind: 'pipeline', id: 'feature', value: { steps: [] } };
    expect(
      requestSchema.safeParse({ method: 'config_write', params: { ...base, revision: null } })
        .success,
    ).toBe(true);
    expect(requestSchema.safeParse({ method: 'config_preview', params: base }).success).toBe(true);
  });

  it('rejects a preview of a specialist, without a value, and with a bad id', () => {
    const base = { repository: '/repo', kind: 'pipeline', id: 'feature', value: {} };
    expect(
      requestSchema.safeParse({ method: 'config_preview', params: { ...base, kind: 'specialist' } })
        .success,
    ).toBe(false);
    expect(
      requestSchema.safeParse({ method: 'config_preview', params: { ...base, id: 'Feature_1' } })
        .success,
    ).toBe(false);
    const { value: _value, ...withoutValue } = base;
    expect(
      requestSchema.safeParse({ method: 'config_preview', params: withoutValue }).success,
    ).toBe(false);
  });
});

describe('repository registry requests', () => {
  const parse = (method: string, params?: Record<string, unknown>) =>
    parseRequest(JSON.stringify({ id: 1, method, params }));

  it('accepts the registry methods and rejects an empty path', () => {
    expect('request' in parse('repositories')).toBe(true);
    expect('request' in parse('repository_add', { path: '/r' })).toBe(true);
    expect('request' in parse('repository_remove', { path: '/r' })).toBe(true);
    expect('error' in parse('repository_add', { path: '' })).toBe(true);
    expect('error' in parse('repository_remove', {})).toBe(true);
  });

  it('parses snapshots with and without repositories and the repositories event', async () => {
    const { streamEventSchema } = await import('../../src/presentation/ipc/contract/index.ts');
    expect(streamEventSchema.safeParse({ event: 'snapshot', seq: 1, runs: [] }).success).toBe(true);
    expect(
      streamEventSchema.safeParse({
        event: 'snapshot',
        seq: 1,
        runs: [],
        repositories: [{ path: '/r' }],
      }).success,
    ).toBe(true);
    expect(
      streamEventSchema.safeParse({ event: 'repositories', seq: 2, repositories: [{ path: '/r' }] })
        .success,
    ).toBe(true);
  });
});

describe('config_models request', () => {
  it('takes a repository and an optional refresh flag', () => {
    const parse = (params: unknown) =>
      requestSchema.safeParse({ method: 'config_models', params }).success;
    expect(parse({ repository: '/r' })).toBe(true);
    expect(parse({ repository: '/r', refresh: true })).toBe(true);
    expect(parse({ repository: '/r', refresh: 'yes' })).toBe(false);
    expect(parse({})).toBe(false);
  });
});

describe('config_catalog request', () => {
  it('needs a repository', () => {
    expect(
      requestSchema.safeParse({ method: 'config_catalog', params: { repository: '/r' } }).success,
    ).toBe(true);
    expect(requestSchema.safeParse({ method: 'config_catalog', params: {} }).success).toBe(false);
  });
});

describe('tag requests', () => {
  const parse = (method: string, params: Record<string, unknown>) =>
    parseRequest(JSON.stringify({ id: 1, method, params }));
  const ok = (method: string, params: Record<string, unknown>) =>
    expect('request' in parse(method, params)).toBe(true);
  const bad = (method: string, params: Record<string, unknown>) =>
    expect('error' in parse(method, params)).toBe(true);

  it('accepts the catalog methods with a repository', () => {
    const repository = '/r';
    ok('tags', { repository });
    ok('tag_add', { repository, name: 'auth' });
    ok('tag_add', { repository, name: 'auth', color: 'blue' });
    ok('tag_edit', { repository, tag: 'auth', name: 'login' });
    ok('tag_edit', { repository, tag: 'auth', color: 'teal' });
    bad('tag_edit', { repository, tag: 'auth' });
    ok('tag_remove', { repository, tag: 'auth' });
    bad('tag_remove', { repository });
    ok('tag_remove', { repository, tags: ['a', 'b'] });
    bad('tag_remove', { repository, tags: [] });
    bad('tag_remove', { repository, tag: 'a', tags: ['a'] });
    bad('tag_remove', { repository, tags: Array.from({ length: 201 }, (_, i) => `t${i}`) });
  });

  it('rejects the catalog methods without a repository', () => {
    for (const [method, params] of [
      ['tags', {}],
      ['tag_add', { name: 'auth' }],
      ['tag_edit', { tag: 'auth', name: 'login' }],
      ['tag_remove', { tag: 'auth' }],
    ] as const) {
      bad(method, params);
      expect(parse(method, params)).toMatchObject({ code: 'invalid_params' });
    }
  });

  it('accepts run_skip only with a boolean skip', () => {
    ok('run_skip', { runId: 'r', step: 'qa', skip: true });
    bad('run_skip', { runId: 'r', step: 'qa' });
  });

  it('accepts run_variant only with a non-empty variant', () => {
    ok('run_variant', { runId: 'r', variant: 'strong' });
    bad('run_variant', { runId: 'r', variant: '  ' });
    bad('run_variant', { runId: 'r' });
  });

  it('accepts run_provider with a provider or null, not with an empty one or none', () => {
    ok('run_provider', { runId: 'r', provider: 'zai' });
    ok('run_provider', { runId: 'r', provider: null });
    bad('run_provider', { runId: 'r', provider: '' });
    bad('run_provider', { runId: 'r' });
  });

  it('takes a run id in run_auto_deliver_cancel', () => {
    ok('run_auto_deliver_cancel', { runId: 'r' });
    bad('run_auto_deliver_cancel', {});
    bad('run_auto_deliver_cancel', { runId: '' });
  });

  it('takes a trimmed title of 1 to 60 characters in run_title', () => {
    ok('run_title', { runId: 'r', title: ' Login ' });
    ok('run_title', { runId: 'r', title: 'x'.repeat(60) });
    bad('run_title', { runId: 'r', title: '' });
    bad('run_title', { runId: 'r', title: '   ' });
    bad('run_title', { runId: 'r', title: 'x'.repeat(61) });
    bad('run_title', { title: 'x' });
  });

  it('needs something to add or remove in run_tags', () => {
    ok('run_tags', { runId: 'r', add: ['auth'] });
    ok('run_tags', { runId: 'r', remove: ['auth'] });
    ok('run_tags', { runId: 'r', add: ['a'], remove: ['b'] });
    bad('run_tags', { runId: 'r' });
    bad('run_tags', { runId: 'r', add: [], remove: [] });
  });

  it('takes tag names in run, queue_add and queue_edit and limits them', () => {
    ok('run', { repository: '/r', pipeline: 'f', task: 'x', tags: ['auth'] });
    ok('queue_add', { repository: '/r', pipeline: 'f', task: 'x', tags: ['auth', 'v2'] });
    ok('queue_edit', { repository: '/r', item: 'q1', tags: [] });
    bad('queue_add', { repository: '/r', pipeline: 'f', task: 'x', tags: ['x'.repeat(31)] });
    bad('queue_add', { repository: '/r', pipeline: 'f', task: 'x', tags: [''] });
    bad('queue_add', {
      repository: '/r',
      pipeline: 'f',
      task: 'x',
      tags: Array.from({ length: 21 }, (_, index) => `t${index}`),
    });
  });

  it('takes allowDuplicate on every request of a person that adds a task, not from a specialist', () => {
    const fresh = { pipeline: 'feature', task: 'x', allowDuplicate: true };
    for (const method of ['run', 'queue_add']) {
      const parsed = parse(method, { repository: '/r', ...fresh });
      expect('request' in parsed && parsed.request.params).toHaveProperty('allowDuplicate', true);
      expect('error' in parse(method, { repository: '/r', ...fresh, allowDuplicate: 'yes' })).toBe(
        true,
      );
    }
    const several = parse('queue_add_projects', { repositories: ['/a', '/b'], ...fresh });
    expect('request' in several && several.request.params).toHaveProperty('allowDuplicate', true);
    const worker = parse('worker_queue_add', { token: 't', ...fresh });
    expect('request' in worker && worker.request.params).not.toHaveProperty('allowDuplicate');
  });

  it('takes from a specialist the fields of a task to change, and at least one of them', () => {
    const own = { token: 't', item: 'q1' };
    const edit = (fields: Record<string, unknown>) =>
      parse('worker_queue_edit', { ...own, ...fields });
    for (const fields of [
      { after: ['q0'] },
      { links: [{ kind: 'blocked_by', target: 'q0' }] },
      { task: 'new text' },
      { groups: [{ title: 'a', task: 'b' }] },
      { title: null },
      { provider: null, variant: 'fast', pipeline: 'feature' },
      { autoDeliver: null, deliveryMode: 'commit', skip: ['qa'] },
    ]) {
      expect('request' in edit(fields)).toBe(true);
    }
    expect('error' in edit({})).toBe(true);
    expect('error' in edit({ task: 'a', groups: [{ title: 'a', task: 'b' }] })).toBe(true);
    expect('error' in parse('worker_queue_edit', { item: 'q1', title: 'x' })).toBe(true);
    // what a specialist may not change is dropped, and alone it leaves nothing to change
    const mixed = edit({ title: 'API', postponed: true, tags: ['a'], parent: 'r0', position: 1 });
    expect('request' in mixed && mixed.request.params).toEqual({ ...own, title: 'API' });
    expect('error' in edit({ postponed: true })).toBe(true);
    expect('error' in edit({ attach: [{ path: '/tmp/a' }] })).toBe(true);
  });

  it('takes the token and the item of a task a specialist removes', () => {
    expect('request' in parse('worker_queue_remove', { token: 't', item: 'q1' })).toBe(true);
    expect('error' in parse('worker_queue_remove', { token: 't' })).toBe(true);
    expect('error' in parse('worker_queue_remove', { item: 'q1' })).toBe(true);
  });

  it('drops tags from a task added by a specialist', () => {
    const parsed = parse('worker_queue_add', { token: 't', pipeline: 'f', task: 'x', tags: ['a'] });
    expect('request' in parsed && parsed.request.params).not.toHaveProperty('tags');
  });
});

describe('stream events of tags', () => {
  it('parses the tags event and a snapshot with and without the catalog', () => {
    expect(
      streamEventSchema.safeParse({ event: 'tags', seq: 1, tags: [{ id: 'a' }] }).success,
    ).toBe(true);
    expect(
      streamEventSchema.safeParse({ event: 'tags', seq: 1, repository: '/r', tags: [{ id: 'a' }] })
        .success,
    ).toBe(true);
    const snapshot = { event: 'snapshot', seq: 1, runs: [] };
    expect(streamEventSchema.safeParse(snapshot).success).toBe(true);
    expect(streamEventSchema.safeParse({ ...snapshot, tags: [{ id: 'a' }] }).success).toBe(true);
  });
});

describe('web panel control', () => {
  it('parses web_status, web_start and web_stop', () => {
    expect(parseRequest(JSON.stringify({ id: 1, method: 'web_status' }))).toEqual({
      id: 1,
      request: { method: 'web_status', params: {} },
    });
    expect(parseRequest(JSON.stringify({ id: 2, method: 'web_stop', params: {} }))).toMatchObject({
      request: { method: 'web_stop' },
    });
    const start = parseRequest(
      JSON.stringify({
        id: 3,
        method: 'web_start',
        params: { token: 'abcdefghijklmnop1234', restart: true },
      }),
    );
    expect(start).toEqual({
      id: 3,
      request: {
        method: 'web_start',
        params: { token: 'abcdefghijklmnop1234', restart: true },
      },
    });
    expect(parseRequest(JSON.stringify({ id: 4, method: 'web_start' }))).toMatchObject({
      request: { params: {} },
    });
  });

  it('rejects a malformed token', () => {
    const parsed = parseRequest(
      JSON.stringify({ id: 5, method: 'web_start', params: { token: 'short' } }),
    );
    expect(parsed).toMatchObject({ id: 5 });
    expect('error' in parsed).toBe(true);
  });

  it('checks the answers', () => {
    const status = {
      running: true,
      host: '127.0.0.1',
      port: 7341,
      auth: 'token',
      url: 'http://127.0.0.1:7341/?token=x',
      reason: null,
      stopped: false,
    };
    expect(webStatusResultSchema.parse(status)).toEqual(status);
    expect(webStartResultSchema.parse({ state: 'restarted', status })).toMatchObject({
      state: 'restarted',
    });
    expect(webStopResultSchema.parse({ state: 'not_running' })).toEqual({ state: 'not_running' });
    expect(webStatusResultSchema.safeParse({ running: true }).success).toBe(false);
    expect(webStartResultSchema.safeParse({ state: 'started' }).success).toBe(false);
    expect(webStopResultSchema.safeParse({ state: 'gone' }).success).toBe(false);
  });
});

describe('background processes', () => {
  it('parses processes and process_kill', () => {
    expect(parseRequest(JSON.stringify({ id: 1, method: 'processes' }))).toEqual({
      id: 1,
      request: { method: 'processes', params: {} },
    });
    expect(
      parseRequest(JSON.stringify({ id: 2, method: 'process_kill', params: { pid: 4242 } })),
    ).toEqual({ id: 2, request: { method: 'process_kill', params: { pid: 4242 } } });
  });

  it.each([0, -1, '1', 1.5])('rejects the pid %j', (pid) => {
    expect(
      'error' in parseRequest(JSON.stringify({ id: 3, method: 'process_kill', params: { pid } })),
    ).toBe(true);
  });
});

describe('specialist tag requests', () => {
  const parse = (method: string, params: object) =>
    requestSchema.safeParse({ method, params }).success;

  it('accepts the shared level as a null repository', () => {
    expect(parse('specialist_tags', {})).toBe(true);
    expect(
      parse('specialist_tags_set', { repository: null, slug: 'qa', tags: [], revision: null }),
    ).toBe(true);
    expect(parse('specialist_tag_rename', { repository: '/repo', from: 'a', to: 'b' })).toBe(true);
    expect(parse('specialist_tag_remove', { repository: null, tag: 'a' })).toBe(true);
  });

  it('rejects a slug that is not a slug and a missing level', () => {
    expect(
      parse('specialist_tags_set', { repository: null, slug: '../x', tags: [], revision: null }),
    ).toBe(false);
    expect(parse('specialist_tag_remove', { tag: 'a' })).toBe(false);
    expect(parse('specialist_tag_rename', { repository: '/repo', from: '', to: 'b' })).toBe(false);
  });

  it('takes an import with at least one slug', () => {
    const base = { repository: '/app', source: '/lib', slugs: ['coder'] };
    expect(parse('specialists_import', base)).toBe(true);
    expect(parse('specialists_import', { ...base, slugs: [] })).toBe(false);
    expect(parse('specialists_import', { ...base, slugs: ['Bad Slug'] })).toBe(false);
  });

  it('takes a pipeline import with at least one id', () => {
    const base = { repository: '/app', source: '/lib', ids: ['quick'] };
    expect(parse('pipelines_import', base)).toBe(true);
    expect(parse('pipelines_import', { ...base, ids: [] })).toBe(false);
    expect(parse('pipelines_import', { ...base, ids: ['Bad Id'] })).toBe(false);
    expect(parse('shared_pipelines', {})).toBe(true);
  });
});

describe('observer requests and events', () => {
  const parse = (method: string, params: object) =>
    requestSchema.safeParse({ method, params }).success;

  it('parses observers without params', () => {
    expect(requestSchema.safeParse({ method: 'observers' }).success).toBe(true);
    expect(parse('observers', {})).toBe(true);
  });

  it('checks only the shape of observers_set', () => {
    expect(parse('observers_set', { settings: { enabled: true, workers: -1 } })).toBe(true);
    expect(parse('observers_set', {})).toBe(false);
    expect(parse('observers_set', { settings: 'x' })).toBe(false);
  });

  it('takes run_observer with a run and a flag', () => {
    expect(parse('run_observer', { runId: 'r', enabled: false })).toBe(true);
    expect(parse('run_observer', { runId: '', enabled: false })).toBe(false);
    expect(parse('run_observer', { runId: 'r' })).toBe(false);
  });

  it('takes the three repair actions with a token', () => {
    const token = 't';
    expect(parse('repair_action', { action: 'answer', token, group: 'g', answer: 'Yes' })).toBe(
      true,
    );
    expect(parse('repair_action', { action: 'answer', token, group: 'g', answer: '  ' })).toBe(
      false,
    );
    expect(parse('repair_action', { action: 'retry', token, group: 'g' })).toBe(true);
    expect(
      parse('repair_action', { action: 'retry', token, group: 'g', refreshConfig: true }),
    ).toBe(true);
    expect(parse('repair_action', { action: 'retry', token })).toBe(false);
    expect(parse('repair_action', { action: 'cancel', token, reason: 'impossible' })).toBe(true);
    expect(
      parse('repair_action', { action: 'cancel', token, group: 'g', reason: 'impossible' }),
    ).toBe(true);
    expect(parse('repair_action', { action: 'cancel', token, reason: ' ' })).toBe(false);
    expect(parse('repair_action', { action: 'cancel', token })).toBe(false);
    expect(parse('repair_action', { action: 'answer', group: 'g', answer: 'x' })).toBe(false);
    expect(parse('repair_action', { action: 'force', token, group: 'g' })).toBe(false);
  });

  it('parses the observers and incident events', () => {
    const incident = { key: 'k', kind: 'failed', group: 'g', detail: 'd' };
    expect(
      streamEventSchema.safeParse({ event: 'observers', seq: 1, observers: { settings: {} } })
        .success,
    ).toBe(true);
    expect(streamEventSchema.safeParse({ event: 'observers', seq: 1 }).success).toBe(false);
    expect(
      streamEventSchema.safeParse({
        event: 'incident',
        seq: 2,
        runId: 'r',
        repository: '/repo',
        incident,
      }).success,
    ).toBe(true);
    expect(
      streamEventSchema.safeParse({
        event: 'incident',
        seq: 2,
        runId: 'r',
        repository: '/repo',
        incident: { ...incident, kind: 'other' },
      }).success,
    ).toBe(false);
  });
});
