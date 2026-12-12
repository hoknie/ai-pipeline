import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { RunReads } from '../../../../src/feature/runs/services/reads.ts';
import { bridgedServers } from '../../../../src/feature/runs/services/effects/conversations.ts';
import { remoteHandlers } from '../../../../src/presentation/ipc/handlers/integrations/remote.ts';
import { runRemoteBridge } from '../../../../src/presentation/mcp/remote-bridge.ts';
import { workerFixture } from './worker-fixture.ts';

describe('single-unit remote bridge fence', () => {
  it('refuses missing/stale scope before forwarding or reading a remote secret', async () => {
    const h = workerFixture();
    for (const specialist of h.state.run.config.specialists)
      specialist.mcp = { registry: { command: '', args: [], env: {}, connection: 'main' } };
    const reads = new RunReads(h.dependencies as never);
    const forward = vi.fn(async (_request: Record<string, unknown>) => ({
      jsonrpc: '2.0',
      id: 1,
      result: {},
    }));
    const context = { services: { runs: { reads }, serviceRegistry: { forwarder: { forward } } } };
    const params = {
      token: 'live-token',
      server: 'registry',
      message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'write' } },
    };
    for (const singleUnit of [undefined, { ...h.scope, inputRev: 'stale' }]) {
      const result = await remoteHandlers.mcp_remote_forward(
        { ...params, singleUnit },
        context as never,
      );
      expect(result.message).toHaveProperty('error');
      expect(forward).not.toHaveBeenCalled();
    }
    await remoteHandlers.mcp_remote_forward({ ...params, singleUnit: h.scope }, context as never);
    expect(forward).toHaveBeenCalledOnce();
    expect(forward.mock.calls[0]?.[0]).toMatchObject({ message: params.message });
  });

  it('carries scope outside JSON-RPC without changing remote tool arguments', async () => {
    const { scope } = workerFixture();
    const servers = bridgedServers(
      { registry: { command: '', args: [], env: {}, connection: 'main' } },
      ['aip'],
      'live-token',
      '/socket',
      scope,
    );
    expect(servers.registry?.args.slice(-2)).toEqual(['--single-unit', JSON.stringify(scope)]);
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    const send = vi.fn(async (_method: string, _params: Record<string, unknown>) => ({
      message: null,
    }));
    const done = runRemoteBridge({
      token: 'live-token',
      server: 'registry',
      singleUnit: scope,
      input,
      output,
      send,
    });
    const message = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'write', arguments: { x: 1 } },
    };
    input.end(`${JSON.stringify(message)}\n`);
    await done;
    expect(send).toHaveBeenCalledWith('mcp_remote_forward', {
      token: 'live-token',
      server: 'registry',
      singleUnit: scope,
      message,
    });
  });
});
