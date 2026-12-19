import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { ObservationsView } from '../../src/feature/runs/types/index.ts';
import { createHostServer } from '../../src/presentation/mcp/host.ts';
import type { Send } from '../../src/presentation/mcp/tools.ts';
import type { Harness } from './harness.ts';

const exec = promisify(execFile);

type Scope = { runId: string; group: string; attempt?: number; step?: string };

/** All three clients use the same live daemon, including a separate CLI process. */
export async function readObservationsClients(h: Harness, entry: string, scope: Scope) {
  const server = createHostServer({ send: h.call as Send, cwd: h.repo });
  const client = new Client({ name: 'observation-acceptance', version: '1' });
  try {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    const ipc = (await h.call('run_observations', scope)) as ObservationsView;
    const cli = await exec(
      process.execPath,
      [
        entry,
        'observations',
        scope.runId,
        '--group',
        scope.group,
        ...(scope.attempt === undefined ? [] : ['--attempt', String(scope.attempt)]),
        ...(scope.step === undefined ? [] : ['--step', scope.step]),
        '--json',
      ],
      { cwd: h.repo, env: h.environment, timeout: 15_000 },
    );
    const mcp = await client.callTool({
      name: 'swarm_run_observations',
      arguments: {
        run_id: scope.runId,
        group: scope.group,
        ...(scope.attempt === undefined ? {} : { attempt: scope.attempt }),
        ...(scope.step === undefined ? {} : { step: scope.step }),
      },
    });
    assert(!mcp.isError);
    const text = (mcp.content as { type: string; text: string }[]).find(
      (part) => part.type === 'text',
    )?.text;
    const block = /```json\n([\s\S]*)\n```/.exec(text ?? '');
    assert(block?.[1], 'host MCP did not return the structured observations view');
    assert.deepEqual(JSON.parse(cli.stdout), ipc);
    assert.deepEqual(JSON.parse(block[1]), ipc);
    return ipc;
  } finally {
    try {
      await client.close();
    } finally {
      await server.close();
    }
  }
}
