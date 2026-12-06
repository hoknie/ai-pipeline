import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createWorkerServer } from '../../src/presentation/mcp/worker.ts';
import { parseRequest } from '../../src/presentation/ipc/contract/index.ts';
import { checkHandlers } from '../../src/presentation/ipc/handlers/checks/handlers.ts';
import type { IpcContext } from '../../src/presentation/ipc/handlers/index.ts';
import type { Send } from '../../src/presentation/mcp/tools.ts';
import { workerToolNames } from '../../src/feature/agents/types/index.ts';
import { checkRequestSchema } from '../../src/presentation/ipc/contract/checks/checks.ts';

async function connect(send: Send) {
  const server = createWorkerServer({ token: 'live-token', split: false, send });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(clientSide);
  return client;
}

function text(result: Awaited<ReturnType<Client['callTool']>>) {
  return (result.content as { text: string }[])[0]!.text;
}

describe('strict managed check worker transport', () => {
  it('accepts the exact reason boundary and attributes overflow to rerun.reason', () => {
    const request = { checkId: 'gate', rerun: { previousId: 'r', reason: 'x'.repeat(1000) } };
    expect(checkRequestSchema.parse(request)).toEqual(request);
    const rejected = checkRequestSchema.safeParse({
      ...request,
      rerun: { ...request.rerun, reason: 'x'.repeat(1001) },
    });
    expect(rejected.success).toBe(false);
    if (!rejected.success)
      expect(rejected.error.issues).toContainEqual(
        expect.objectContaining({
          path: ['rerun', 'reason'],
          code: 'too_big',
          maximum: 1000,
        }),
      );
  });
  it('forwards only worker fields with the current token through the typed handlers', async () => {
    const checks = {
      request: vi.fn(async () => ({ receiptId: 'r1', status: 'running' })),
      status: vi.fn(async () => ({ receiptId: 'r1', status: 'failed', outputAvailable: true })),
      readOutput: vi.fn(async () => ({ base64: 'eA==', nextOffset: 1, eof: true })),
    };
    const context = { services: { runs: { checks } } } as unknown as IpcContext;
    const client = await connect(async (method, params) => {
      const parsed = parseRequest(JSON.stringify({ id: 1, method, params }));
      if (!('request' in parsed)) throw new Error(parsed.error);
      const handler = checkHandlers[method as keyof typeof checkHandlers];
      return handler(parsed.request.params as never, context);
    });
    try {
      const requested = await client.callTool({
        name: 'swarm_check_request',
        arguments: { checkId: 'gate', rerun: { previousId: 'r0', reason: 'flaky service' } },
      });
      expect(JSON.parse(text(requested))).toEqual({ receiptId: 'r1', status: 'running' });
      expect(checks.request).toHaveBeenCalledWith({
        token: 'live-token',
        checkId: 'gate',
        rerun: { previousId: 'r0', reason: 'flaky service' },
      });
      await client.callTool({ name: 'swarm_check_status', arguments: { receiptId: 'r1' } });
      await client.callTool({
        name: 'swarm_check_read_output',
        arguments: { receiptId: 'r1', stream: 'stderr', offset: 0, limit: 64 },
      });
      expect(checks.status).toHaveBeenCalledWith({ token: 'live-token', receiptId: 'r1' });
      expect(checks.readOutput).toHaveBeenCalledWith({
        token: 'live-token',
        receiptId: 'r1',
        stream: 'stderr',
        offset: 0,
        limit: 64,
      });
      expect(checks.request).toHaveBeenCalledTimes(1);
    } finally {
      await client.close();
    }
  });

  it('rejects unknown fields and invalid ranges at both MCP and IPC before service admission', async () => {
    const send = vi.fn(async () => ({}));
    const client = await connect(send);
    const cases: [string, Record<string, unknown>][] = [
      ['request', { checkId: 'gate', argv: ['evil'] }],
      ['request', { checkId: 'gate', cwd: '/outside' }],
      ['request', { checkId: 'gate', env: { SECRET: 'x' } }],
      ['request', { checkId: 'gate', token: 'foreign' }],
      ['request', { checkId: 'gate', scope: 'final' }],
      ['request', { checkId: 'gate', status: 'passed' }],
      ['request', { checkId: 'gate', rerun: { previousId: 'r', reason: ' ' } }],
      ['request', { checkId: 'gate', rerun: { previousId: 'r', reason: 'x'.repeat(1001) } }],
      ['request', { checkId: 'gate', rerun: { previousId: 'r', reason: 'flaky', budget: 9 } }],
      ['status', { receiptId: 'r', logRef: 'foreign' }],
      ['read_output', { receiptId: 'r', stream: 'stdout', offset: -1, limit: 1 }],
      ['read_output', { receiptId: 'r', stream: 'stderr', offset: 0.5, limit: 1 }],
      ['read_output', { receiptId: 'r', stream: 'stdout', offset: 0, limit: 0 }],
      ['read_output', { receiptId: 'r', stream: 'stdout', offset: 0, limit: 65537 }],
      ['read_output', { receiptId: 'r', stream: 'both', offset: 0, limit: 1 }],
    ];
    try {
      for (const [operation, args] of cases) {
        const result = await client.callTool({ name: `swarm_check_${operation}`, arguments: args });
        expect(result.isError, JSON.stringify(args)).toBe(true);
        // A token is legitimate only on the IPC boundary, not in MCP arguments.
        if ('token' in args) continue;
        const parsed = parseRequest(
          JSON.stringify({
            id: 1,
            method: `worker_check_${operation}`,
            params: { ...args, token: 'live-token' },
          }),
        );
        expect(parsed).toMatchObject({ code: 'invalid_params' });
      }
      expect(send).not.toHaveBeenCalled();
    } finally {
      await client.close();
    }
  });

  it.each(['supported', 'gap', 'legacy'])(
    'exposes tools and honest guidance in %s mode',
    async (mode) => {
      const client = await connect(async () => {
        if (mode !== 'supported')
          throw new Error(
            'capability gap: previous legacy shell path has no receipts; managed gate is not downgraded',
          );
        return { receiptId: 'r', status: 'running' };
      });
      try {
        const tools = (await client.listTools()).tools;
        const names = tools.map((tool) => tool.name);
        expect(names).toEqual(workerToolNames({ split: false, queue: false, repair: false }));
        const request = tools.find((tool) => tool.name === 'swarm_check_request')!;
        expect(request.inputSchema.additionalProperties).toBe(false);
        expect(request.description).toContain('previous legacy shell path produces no receipts');
        expect(request.description).toContain('rerun:{previousId,reason}');
        const report = JSON.stringify(tools.find((tool) => tool.name === 'swarm_report'));
        expect(report).toContain('fresh daemon final receipts');
        expect(report).toContain('Legacy reports do not create receipts');
        const result = await client.callTool({
          name: request.name,
          arguments: { checkId: 'gate' },
        });
        expect(Boolean(result.isError)).toBe(mode !== 'supported');
        if (mode !== 'supported') expect(text(result)).toContain('managed gate is not downgraded');
      } finally {
        await client.close();
      }
    },
  );

  it('teaches saved-page diagnostics, current inputs and deliberate repeats in the coder template', () => {
    const template = readFileSync('templates/aip/specialists/coder.yaml', 'utf8');
    for (const hint of [
      'swarm_check_request',
      'swarm_check_status',
      'swarm_check_read_output',
      'nextOffset until eof',
      'After an',
      'previousId, reason',
      'no receipts',
      'managed gate',
    ])
      expect(template).toContain(hint);
  });
});
