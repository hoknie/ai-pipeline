import { afterEach, describe, expect, it, vi } from 'vitest';

import { RunReads } from '../../../src/feature/runs/services/reads.ts';
import {
  Forwarder,
  serviceRegistryAdapter,
} from '../../../src/feature/service-registry/services/index.ts';
import type { McpReply } from '../../../src/feature/service-registry/types/index.ts';
import { remoteHandlers } from '../../../src/presentation/ipc/handlers/integrations/remote.ts';
import { fixture, type Fixture } from '../integrations/helpers.ts';
import { workerFixture } from '../runs/unit/worker-fixture.ts';

const fixtures: Fixture[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const f of fixtures.splice(0)) f.database.close();
});

async function setup() {
  const transport = {
    post: vi.fn(async (): Promise<McpReply> => ({ message: null, sessionId: 'remote-session' })),
    close: vi.fn(async () => {}),
    download: vi.fn(async () => Buffer.alloc(0)),
  };
  const f = fixture({
    adapters: [serviceRegistryAdapter({ transport, proxyFor: () => null })],
  });
  fixtures.push(f);
  const connection = await f.services.connections.add({
    kind: 'service-registry',
    name: 'main',
    global: true,
    params: { url: 'https://registry.example' },
  });
  await f.services.connections.setSecret(connection.id, 'token', 'test-token');
  await f.services.connections.enable(connection.id);
  const forwarder = new Forwarder({
    transport,
    integrations: () => f.services,
    proxyFor: () => null,
  });
  const h = workerFixture();
  for (const specialist of h.state.run.config.specialists)
    specialist.mcp = { registry: { command: '', args: [], env: {}, connection: 'main' } };
  const reads = new RunReads(h.dependencies as never);
  const params = {
    token: 'live-token',
    server: 'registry',
    singleUnit: h.scope,
    message: { jsonrpc: '2.0', id: 1, method: 'initialize' },
  };
  const call = () =>
    remoteHandlers.mcp_remote_forward(params, {
      services: { runs: { reads }, serviceRegistry: { forwarder } },
    } as never);
  const secret = Promise.withResolvers<string>();
  vi.spyOn(f.services.secrets, 'read').mockImplementationOnce(() => secret.promise);
  return { f, h, forwarder, transport, connection, secret, call };
}

describe('remote forwarding revocation during asynchronous lookup', () => {
  it.each(['revoked', 'exited', 'finished'] as const)(
    'does not post or open a session when admission becomes %s during secret lookup',
    async (change) => {
      const { h, forwarder, transport, secret, call } = await setup();
      const pending = call();
      if (change === 'finished') h.attempt.status = 'finished';
      else h.group.singleUnit!.admissions[0]![change] = true;
      secret.resolve('test-token');
      expect(await pending).toMatchObject({ message: { error: { message: 'attempt_finished' } } });
      expect(transport.post).not.toHaveBeenCalled();
      await forwarder.close('live-token');
      expect(transport.close).not.toHaveBeenCalled();
    },
  );

  it('does not create a session after close overtakes the secret lookup', async () => {
    const { h, forwarder, transport, secret, call } = await setup();
    const pending = call();
    await forwarder.close('live-token');
    secret.resolve('test-token');
    expect(await pending).toMatchObject({ message: { error: { message: 'attempt_finished' } } });
    // Future calls use current authority, rather than permanent token tombstones.
    h.attempt.status = 'finished';
    expect(await call()).toMatchObject({ message: { error: { message: 'attempt_finished' } } });
    expect(transport.post).not.toHaveBeenCalled();
    expect(transport.close).not.toHaveBeenCalled();
  });

  it('retains cancellation only while operations are deferred, including legacy tokens', async () => {
    const { forwarder, transport, secret, call } = await setup();
    const pending = call();
    await forwarder.close('live-token');
    const operations = (forwarder as unknown as { pending: Map<string, unknown> }).pending;
    expect(operations.size).toBe(1);
    for (let index = 0; index < 1000; index += 1) await forwarder.close(`legacy-${index}`);
    expect(operations.size).toBe(1);
    secret.resolve('test-token');
    expect(await pending).toMatchObject({ message: { error: { message: 'attempt_finished' } } });
    expect(operations.size).toBe(0);
    expect(transport.post).not.toHaveBeenCalled();
  });

  it('rechecks connection authorization after the secret lookup', async () => {
    const { f, connection, transport, secret, call } = await setup();
    const pending = call();
    await f.services.connections.disable(connection.id);
    secret.resolve('test-token');
    expect(await pending).toMatchObject({ message: { error: { message: 'connection_disabled' } } });
    expect(transport.post).not.toHaveBeenCalled();
  });

  it('posts normally when admission remains live after the secret lookup', async () => {
    const { transport, secret, call } = await setup();
    const pending = call();
    expect(transport.post).not.toHaveBeenCalled();
    secret.resolve('test-token');
    expect(await pending).toEqual({ message: null });
    expect(transport.post).toHaveBeenCalledOnce();
  });

  it('closes an initialize response arriving after the attempt was closed', async () => {
    const { forwarder, transport, secret, call } = await setup();
    const response = Promise.withResolvers<McpReply>();
    const posted = Promise.withResolvers<void>();
    transport.post.mockImplementationOnce(() => {
      posted.resolve();
      return response.promise;
    });
    const pending = call();
    secret.resolve('test-token');
    await posted.promise;
    await forwarder.close('live-token');
    response.resolve({ message: null, sessionId: 'late-session' });
    expect(await pending).toMatchObject({ message: { error: { message: 'attempt_finished' } } });
    expect(transport.close).toHaveBeenCalledOnce();
    expect(transport.close).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'late-session' }),
    );
  });
});
