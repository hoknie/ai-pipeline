import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import { createWorkerServer } from '../../src/presentation/mcp/worker.ts';
import { parseRequest } from '../../src/presentation/ipc/contract/index.ts';
import { runHandlers } from '../../src/presentation/ipc/handlers/runs.ts';
import type { IpcContext } from '../../src/presentation/ipc/handlers/index.ts';
import { RunRequests } from '../../src/feature/runs/services/requests.ts';
import { systemPrompt } from '../../src/feature/agents/types/index.ts';
import { workerFixture } from '../feature/runs/unit/worker-fixture.ts';

describe('single-unit worker transport', () => {
  it('delivers the saved assignment and authorizes MCP reports through IPC', async () => {
    const h = workerFixture();
    h.attempt.input.singleUnit = h.scope;
    const specialist = h.state.run.config.specialists[0]!;
    expect(systemPrompt(specialist, h.attempt.input)).toContain(JSON.stringify(h.scope));
    const requests = new RunRequests(h.dependencies as never);
    const context = { services: { runs: { requests } } } as unknown as IpcContext;
    const server = createWorkerServer({
      token: 'live-token',
      split: false,
      send: async (method, params) => {
        const parsed = parseRequest(JSON.stringify({ id: 1, method, params }));
        if (!('request' in parsed)) throw new Error(parsed.error);
        if (parsed.request.method !== 'report') throw new Error('unexpected method');
        return runHandlers.report(parsed.request.params, context);
      },
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(clientSide);
    try {
      for (const header of [
        undefined,
        { ...h.scope, planRevision: 'old' },
        { ...h.scope, groupId: 'other' },
      ]) {
        const response = await client.callTool({
          name: 'swarm_report',
          arguments: {
            verdict: 'done',
            summary: 'finished',
            ...(header ? { singleUnit: header } : {}),
          },
        });
        expect(response.isError).toBe(true);
        expect(h.apply).not.toHaveBeenCalled();
      }
      const response = await client.callTool({
        name: 'swarm_report',
        arguments: {
          verdict: 'done',
          summary: 'finished',
          singleUnit: h.scope,
        },
      });
      expect(response.isError).toBeFalsy();
      expect(h.apply).toHaveBeenCalledOnce();
    } finally {
      await client.close();
    }
  });

  it('retains the opt-in descriptor in run requests and rejects invalid fields', () => {
    const singleUnit = {
      v: 1,
      stepId: 'code',
      unitId: 'parser',
      planRevision: 'p7',
      unitRevision: 'u3',
      inputRev: 'i9',
      budgetMs: 10_000,
    };
    const params = {
      repository: '/repo',
      pipeline: 'feature',
      task: 'implement parser',
      singleUnit,
    };
    const parse = (value: unknown) =>
      parseRequest(JSON.stringify({ id: 1, method: 'run', params: value }));
    const parsed = parse(params);
    expect('request' in parsed && parsed.request.params).toEqual(params);
    for (const invalid of [
      { ...singleUnit, v: 2 },
      { ...singleUnit, planRevision: '' },
      { ...singleUnit, unitRevision: '' },
      { ...singleUnit, inputRev: '' },
      { ...singleUnit, budgetMs: -1 },
      { ...singleUnit, budgetMs: 0.1 },
    ]) {
      expect(parse({ ...params, singleUnit: invalid })).toHaveProperty('error');
    }
  });

  it('preserves the header through every scoped mutating worker tool', async () => {
    const h = workerFixture();
    const send = vi.fn(async (method: string, params: Record<string, unknown>) => {
      const parsed = parseRequest(JSON.stringify({ id: 1, method, params }));
      expect('request' in parsed && parsed.request.params).toHaveProperty('singleUnit', h.scope);
      return { id: 'artifact', item: 'item', receiptId: 'receipt', status: 'running' };
    });
    const server = createWorkerServer({ token: 'live-token', split: true, queue: true, send });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(clientSide);
    try {
      const calls = [
        ['swarm_artifact', { file_name: 'note.md', content: 'note' }],
        ['swarm_check_request', { checkId: 'gate' }],
        ['swarm_split', { groups: [{ title: 'one', task: 'task' }] }],
        ['swarm_queue_add', { pipeline: 'feature', task: 'task' }],
        ['swarm_queue_edit', { item: 'item', task: 'updated' }],
        ['swarm_queue_remove', { item: 'item' }],
      ] as const;
      for (const [name, args] of calls) {
        const result = await client.callTool({ name, arguments: { ...args, singleUnit: h.scope } });
        expect(result.isError).toBeFalsy();
      }
      expect(send).toHaveBeenCalledTimes(calls.length);
    } finally {
      await client.close();
    }
  });

  it('validates malformed headers independently of authorization and legacy calls', () => {
    const { scope } = workerFixture();
    for (const field of [
      'planRevision',
      'unitRevision',
      'inputRev',
      'groupId',
      'admissionId',
    ] as const) {
      const header = { ...scope } as Record<string, unknown>;
      delete header[field];
      for (const [method, params] of [
        ['report', { verdict: 'done', summary: 'done' }],
        ['artifact_publish', { fileName: 'x.md', content: 'text' }],
        ['worker_check_request', { checkId: 'gate' }],
        ['split', { groups: [{ title: 'one', task: 'task' }] }],
        ['worker_queue_remove', { item: 'item' }],
      ] as const) {
        const parsed = parseRequest(
          JSON.stringify({
            id: 1,
            method,
            params: { ...params, token: 'live-token', singleUnit: header },
          }),
        );
        expect(parsed).toHaveProperty('error');
      }
    }
  });
});
