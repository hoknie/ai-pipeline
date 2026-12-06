import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { createHostServer } from '../../src/presentation/mcp/host.ts';
import { createWorkerServer } from '../../src/presentation/mcp/worker.ts';
import { parseRequest } from '../../src/presentation/ipc/contract/index.ts';
import { IpcError } from '../../src/presentation/ipc/client/index.ts';

async function connect(server: ReturnType<typeof createHostServer>) {
  const [left, right] = InMemoryTransport.createLinkedPair();
  await server.connect(right);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(left);
  return client;
}

describe('host-only improvement tools', () => {
  it('mirrors all four IPC calls and preserves error outcomes', async () => {
    const calls: unknown[] = [];
    const client = await connect(
      createHostServer({
        cwd: '/repo',
        send: async (method, params) => {
          const parsed = parseRequest(JSON.stringify({ id: 1, method, params }));
          if (!('request' in parsed)) throw new IpcError(parsed.error);
          calls.push({ method, params });
          if (method === 'improvement_show') throw new IpcError('Improvement not found');
          return { result: params };
        },
      }),
    );
    try {
      const cases = [
        ['improvement_decision_preview', { repository: '/repo', proposalId: 'p' }],
        ['improvement_decision_history', { repository: '/repo', proposalId: 'p' }],
        [
          'improvement_decision_request',
          {
            repository: '/repo',
            proposalId: 'p',
            action: 'accept',
            expectedRevision: 1,
            previewDigest: 'd',
            requestId: 'r',
          },
        ],
        ['improvement_settings_get', { scope: 'global' }],
        [
          'improvement_settings_set',
          { scope: 'project', repository: '/repo', patch: { mode: 'off' }, expectedRevision: 'v' },
        ],
        [
          'improvement_list',
          { repository: '/repo', limit: 1, offset: 0, stage: 'waiting', reason: 'budget' },
        ],
      ] as const;
      for (const [method, params] of cases) {
        const response = await client.callTool({ name: `swarm_${method}`, arguments: { params } });
        expect(response.isError).toBeFalsy();
        expect(JSON.parse((response.content as { text: string }[])[0]!.text)).toEqual({
          result: params,
        });
      }
      const missing = await client.callTool({
        name: 'swarm_improvement_show',
        arguments: { params: { repository: '/repo', id: 'foreign' } },
      });
      expect(missing.isError).toBe(true);
      expect(JSON.stringify(missing)).toContain('Improvement not found');
      expect(calls).toHaveLength(7);
      const tools = await client.listTools();
      expect(tools.tools.some((tool) => tool.name === 'swarm_improvement_decision_confirm')).toBe(
        false,
      );
      const forbiddenConsent = await client.callTool({
        name: 'swarm_improvement_decision_request',
        arguments: {
          params: {
            repository: '/repo',
            proposalId: 'p',
            action: 'accept',
            expectedRevision: 1,
            previewDigest: 'd',
            requestId: 'r',
            human: true,
          },
        },
      });
      expect(forbiddenConsent.isError).toBe(true);
      const count = calls.length;
      const invalid = await client.callTool({
        name: 'swarm_improvement_settings_get',
        arguments: { params: { scope: 'global', repository: '/repo' } },
      });
      expect(invalid.isError).toBe(true);
      const extra = await client.callTool({
        name: 'swarm_improvement_settings_get',
        arguments: { params: { scope: 'global' }, actor: 'admin' },
      });
      expect(extra.isError).toBe(true);
      expect(calls).toHaveLength(count);
    } finally {
      await client.close();
    }
  });

  it.each([false, true])('does not grant tools to worker (repair=%s)', async (repair) => {
    const server = createWorkerServer({
      token: 't',
      split: false,
      queue: false,
      repair,
      send: async () => ({}),
    });
    const client = await connect(server);
    try {
      const { tools } = await client.listTools();
      expect(tools.filter((tool) => tool.name.includes('improvement'))).toEqual([]);
    } finally {
      await client.close();
    }
  });
});
