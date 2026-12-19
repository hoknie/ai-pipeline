import { describe, it, expect } from 'vitest';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPiRuntime } from '../../../src/feature/agents/clients/pi/index.ts';
import { decide } from '../../../src/feature/agents/clients/pi/gate.ts';
import { conversationContext } from './conversation-context.ts';
const pi = createPiRuntime();

describe('Pi runtime', () => {
  it('charges each completed compaction once in live usage and transcript', () => {
    const parser = pi.createParser();
    const usage = { input: 21347, output: 1833, cacheRead: 8000, cacheWrite: 2, reasoning: 400 };
    const lines = [
      { type: 'compaction_start' },
      { type: 'compaction_end', result: { usage } },
      { type: 'compaction_end', result: null },
      { type: 'compaction_end', result: { usage: { input: -1, output: 2 } } },
      {
        type: 'message_end',
        message: { role: 'assistant', content: [], usage: { input: 10, output: 5 } },
      },
    ].map((e) => JSON.stringify(e));
    lines.forEach((l) => parser.push(l));
    expect(parser.usage()).toEqual({ inputTokens: 21359, outputTokens: 1838 });
    expect(parser.outcome().usage).toEqual(parser.usage());
    expect(pi.transcript(lines)).toMatchObject([
      { kind: 'result', inputTokens: 21349, outputTokens: 1833 },
      { kind: 'result', inputTokens: 10, outputTokens: 5 },
    ]);
  });
  it('ends the turn only on a successful report from the current worker', async () => {
    const launch = pi.buildLaunch(conversationContext('pi'));
    const file = launch.files.find((f) => f.path.endsWith('/policy.mjs'))!;
    const server = JSON.parse(
      launch.files.find((f) => f.path.endsWith('/policy.json'))!.content,
    ).server;
    const extension = await import(
      /* @vite-ignore */ 'data:text/javascript;base64,' +
        Buffer.from(file.content).toString('base64')
    );
    const handlers = new Map();
    extension.default({ on: (name: string, handler: unknown) => handlers.set(name, handler) });
    let stopped = 0;
    const result = (
      name: string,
      isError = false,
      message = 'Recorded verdict done. You can stop now.',
    ) =>
      handlers.get('tool_result')(
        { toolName: name, isError, content: [{ type: 'text', text: message }] },
        { abort: () => stopped++ },
      );
    const name = 'mcp__' + server + '__swarm_report';
    result('mcp__old__swarm_report');
    result(name, true);
    result(name, false, 'invalid report');
    expect(stopped).toBe(0);
    result(name);
    expect(stopped).toBe(1);
  });
  it('runs only listed QA commands and disables direct editing', () => {
    const c = conversationContext('pi');
    c.specialist.slug = 'qa';
    const launch = pi.buildLaunch(c);
    const policy = JSON.parse(launch.files.find((f) => f.path.endsWith('/policy.json'))!.content);
    expect(decide(policy, { toolName: 'bash', input: { command: 'npm test' } }).block).toBe(false);
    expect(decide(policy, { toolName: 'write', input: { path: 'ok' } }).block).toBe(true);
    expect(launch.env.RTK_DISABLED).toBe('1');
  });
  it('keeps key values out of configuration, only loads explicit extensions, and fences each tool', () => {
    const c = conversationContext('pi', {
      environment: { AIP_PI_BASE_URL: 'https://example.test/v1', AIP_PI_API_KEY: 'private-key' },
    });
    const l = pi.buildLaunch(c);
    expect(l.args).toEqual(
      expect.arrayContaining([
        '--no-approve',
        '--no-extensions',
        'builtin:mcp',
        '--session-id',
        c.sessionId,
      ]),
    );
    expect(JSON.stringify(l)).not.toContain('private-key');
    const config = (name: string) =>
      JSON.parse(l.files.find((f) => f.path.endsWith('/' + name))!.content);
    expect(config('models.json').providers.aip.apiKey).toBe('$AIP_PI_API_KEY');
    const p = config('policy.json');
    expect(config('mcp.json').mcpServers[p.server].exposure).toBe('direct');
    const blocked = (toolName: string, input: unknown = {}) => decide(p, { toolName, input }).block;
    expect(blocked('mcp__' + p.server + '__swarm_report')).toBe(false);
    expect(blocked('mcp__' + p.server + '__swarm_split')).toBe(true);
    expect(blocked('mcp__aip_old__swarm_report')).toBe(true);
    expect(blocked('bash', { command: 'npm test' })).toBe(false);
    expect(blocked('bash', { command: 'npm test && echo hello' })).toBe(true);
    expect(blocked('write', { path: '../secret' })).toBe(true);
    expect(blocked('read', { path: '~/secret' })).toBe(true);
    expect(blocked('write', { path: 'ok' })).toBe(false);
    expect(blocked('codemode')).toBe(true);
    expect(
      decide({ ...p, permissions: 'read' }, { toolName: 'edit', input: { path: 'ok' } }).block,
    ).toBe(true);
    expect(decide(null, {}).block).toBe(true);
  });
  it('requires exact session history and resumes only its JSONL file', () => {
    const c = conversationContext('pi', { resumeSession: 'abc' });
    const dir = c.conversationDirectory!;
    const path = join(dir, 'pi-sessions', 'timestamp_abc.jsonl');
    mkdirSync(join(dir, 'pi-sessions'), { recursive: true });
    const header = JSON.stringify({ type: 'session', id: 'abc' });
    writeFileSync(path, header + '\n');
    expect(() => pi.buildLaunch(c)).toThrow(/history/);
    const turn = JSON.stringify({ type: 'message', message: { role: 'user', content: 'hi' } });
    appendFileSync(path, turn + '\n');
    expect(pi.buildLaunch(c).args).toContain(path);
    const a = pi.historyFingerprint!(dir, 'abc');
    expect(a).toBeTruthy();
    appendFileSync(path, turn + '\n');
    expect(pi.historyFingerprint!(dir, 'abc')).not.toBe(a);
    writeFileSync(path, header.replace('abc', 'other') + '\n' + turn);
    expect(pi.canResume!(dir, 'abc')).toBe(false);
  });
  it('counts only completed assistant messages, excludes cache reads and avoids double counting reasoning', () => {
    const p = pi.createParser();
    const lines = [
      { type: 'session', id: 's1' },
      { type: 'message_update' },
      {
        type: 'message_end',
        message: {
          role: 'assistant',
          usage: { input: 12, output: 9, reasoning: 5, cacheRead: 300, cacheWrite: 2 },
          content: [{ type: 'text', text: 'answer' }],
        },
      },
      {
        type: 'message_end',
        message: { role: 'assistant', stopReason: 'error', errorMessage: 'fail', content: [] },
      },
    ].map((v) => JSON.stringify(v));
    lines.forEach((l) => p.push(l));
    expect(p.outcome()).toMatchObject({
      sessionId: 's1',
      usage: { inputTokens: 14, outputTokens: 9 },
      error: 'fail',
    });
    expect(pi.transcript(lines)[0]).toMatchObject({ kind: 'text', text: 'answer' });
  });
});
