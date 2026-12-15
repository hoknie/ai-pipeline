import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createHostServer } from '../../src/presentation/mcp/host.ts';
import type { Send } from '../../src/presentation/mcp/tools.ts';
import type { ObservationsView } from '../../src/feature/runs/types/index.ts';
import type { Harness } from './harness.ts';

export const cliEntry = join(import.meta.dirname, '../../src/cli/main.ts');

export async function readDecisionClients(
  h: Harness,
  runId: string,
  group: string,
  attempt: number,
) {
  const server = createHostServer({ send: h.call as Send, cwd: h.repo });
  const client = new Client({ name: 'progress-contract', version: '1' });
  try {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    const ipc = (await h.call('run_observations', { runId, group, attempt })) as ObservationsView;
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [cliEntry, 'observations', runId, '--group', group, '--attempt', String(attempt), '--json'],
      { cwd: h.repo, env: h.environment, timeout: 10000 },
    );
    const mcp = await client.callTool({
      name: 'swarm_run_observations',
      arguments: { run_id: runId, group, attempt },
    });
    const text = (mcp.content as { type: string; text: string }[]).find(
      (p) => p.type === 'text',
    )?.text;
    const block = text && /```json\n([\s\S]*)\n```/.exec(text);
    if (mcp.isError || !block) throw new Error(`Missing host response: ${text}`);
    return {
      ipc,
      cli: JSON.parse(stdout) as ObservationsView,
      mcp: JSON.parse(block[1]!) as ObservationsView,
    };
  } finally {
    await client.close();
    await server.close();
  }
}
