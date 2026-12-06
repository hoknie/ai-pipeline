import { describe, expect, it, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { improvementConfirmationRoute } from '../../../src/presentation/web/routes/improvements/decisions.ts';
import { requestContext } from '../../../src/presentation/web/auth/context.ts';
import type { RouteKit } from '../../../src/presentation/web/routes/types.ts';
import { createDecisionAuthorization } from '../../../src/app/improvements/decisions/authorization.ts';
import { actorOf, type User } from '../../../src/feature/identity/types/index.ts';
import type {
  DecisionAuthorization,
  DecisionPreview,
  DecisionReceipt,
} from '../../../src/feature/improvements/types/index.ts';
import type { ImprovementDecisionRequest } from '../../../src/presentation/ipc/contract/index.ts';
import { improvementDecisionHandlers } from '../../../src/presentation/ipc/handlers/improvements/decisions.ts';
import type { IpcContext } from '../../../src/presentation/ipc/handlers/types.ts';
import type { DecisionAuthorizationDependencies } from '../../../src/app/improvements/decisions/authorization.ts';

const user: User = {
  id: 'operator',
  email: 'operator@example.com',
  name: 'Operator',
  attributes: {},
  source: 'local',
  subject: null,
  disabled: false,
  createdAt: 0,
  lastLoginAt: null,
};
const command = {
  action: 'accept' as const,
  repository: '/repo',
  proposalId: 'p',
  expectedRevision: 1,
  previewDigest: 'digest',
  requestId: 'request',
};
const authorization: DecisionAuthorization = {
  ...command,
  pipeline: 'feature',
  sourceRootIds: ['root'],
};

function setup() {
  let now = 1;
  let active = true;
  let allowed = true;
  const identity = {
    sessions: {
      resolve: vi.fn((secret: string) => (active && secret === 'browser-session' ? user : null)),
    },
    users: { byId: () => (active ? user : null) },
  };
  const can = vi.fn((_actor, _action, resource) => allowed && resource.repository === '/repo');
  const presence = vi.fn(async () => true);
  const factory = createDecisionAuthorization({
    identity,
    access: { can },
    sourceResource: () => ({
      repository: '/repo',
      pipeline: 'feature',
      tags: ['private'],
      author: 'author',
    }),
    now: () => now,
    presence,
  } as unknown as DecisionAuthorizationDependencies);
  const value = {
    ...command,
    pipeline: 'feature',
    evidence: [],
    diff: 'safe diff',
    beforeSnapshot: 'private publication',
    afterSnapshot: 'private publication',
    config: { private: true },
    tree: { private: true },
  } as unknown as DecisionPreview;
  const preview = vi.fn(async () => value);
  const decide = vi.fn(async (_cmd, context) => {
    await factory.authorization.authorize(context, authorization);
    await factory.authorization.confirm(context, authorization);
    return {
      ...command,
      action: 'accept',
      id: 'receipt',
      actor: user.id,
      at: now,
      improvementId: 'i',
      preview: value,
    } as DecisionReceipt;
  });
  const context = {
    actor: actorOf(user),
    services: {
      now: () => now,
      identity,
      improvementDecisionContexts: factory,
      access: { can },
      config: { serverSettings: () => ({ enabled: true }) },
      registry: { entry: () => null },
      improvements: { decisions: { preview, decide, history: vi.fn(async () => []) } },
    },
  } as unknown as IpcContext;
  return {
    factory,
    presence,
    async confirmed(request: ImprovementDecisionRequest = command) {
      return factory.confirmed(
        'browser-session',
        request,
        await factory.localPanelAuthority.confirm(
          request,
          'browser-session',
          now + 60_000,
          'feature',
        ),
      );
    },
    async proof() {
      return factory.localPanelAuthority.confirm(
        command,
        'browser-session',
        now + 60_000,
        'feature',
      );
    },
    can,
    context,
    decide,
    preview,
    expire: () => {
      now += 300_001;
    },
    revoke: () => {
      allowed = false;
    },
    logout: () => {
      active = false;
    },
  };
}

describe('independent panel consent', () => {
  it('refuses pending and the native dialog when write is revoked but read remains allowed', async () => {
    const box = setup();
    const pending = await improvementDecisionHandlers.improvement_decision_request(
      command,
      box.context,
    );
    if (!('confirmationId' in pending)) throw new Error('expected pending');
    box.can.mockImplementation(
      (_actor, action, resource) => action !== 'config.write' && resource.repository === '/repo',
    );
    const params = { confirmationId: pending.confirmationId };
    await expect(
      improvementDecisionHandlers.improvement_decision_pending(params, box.context),
    ).rejects.toMatchObject({ code: 'improvements.authorization' });
    const confirm = vi.fn();
    const call = vi.fn(async () =>
      improvementDecisionHandlers.improvement_decision_pending(params, box.context),
    );
    const route = improvementConfirmationRoute({
      call,
      options: {
        server: { publicUrl: 'https://panel.example.com' },
        decisionAuthority: { confirm },
      },
    } as unknown as RouteKit);
    await expect(
      requestContext.run({ actor: user.id }, () =>
        route.handle({
          incoming: {
            headers: {
              'content-type': 'application/json',
              origin: 'https://panel.example.com',
              cookie: 'aip_session=browser-session',
            },
            async *[Symbol.asyncIterator]() {
              yield Buffer.from(JSON.stringify(params));
            },
          } as unknown as IncomingMessage,
          response: { writeHead: vi.fn(), end: vi.fn() } as unknown as ServerResponse,
          url: new URL('https://panel.example.com'),
          match: [] as unknown as RegExpExecArray,
          verb: 'POST',
        }),
      ),
    ).rejects.toMatchObject({ code: 'improvements.authorization' });
    expect(call).toHaveBeenCalledWith('improvement_decision_pending', params);
    expect(confirm).not.toHaveBeenCalled();
    expect(box.presence).not.toHaveBeenCalled();
    expect(box.decide).not.toHaveBeenCalled();
    expect(box.can).toHaveBeenCalledWith(box.context.actor, 'config.write', {
      repository: '/repo',
      pipeline: 'feature',
    });
  });

  it('checks the current preview scope again after asynchronous refresh', async () => {
    const box = setup();
    const pending = await improvementDecisionHandlers.improvement_decision_request(
      command,
      box.context,
    );
    if (!('confirmationId' in pending)) throw new Error('expected pending');
    const preview = await box.preview();
    box.preview.mockResolvedValue({ ...preview, pipeline: 'restricted' });
    box.can.mockImplementation(
      (_actor, action, resource) => action !== 'config.write' || resource.pipeline === 'feature',
    );
    await expect(
      improvementDecisionHandlers.improvement_decision_pending(
        { confirmationId: pending.confirmationId },
        box.context,
      ),
    ).rejects.toMatchObject({ code: 'improvements.authorization' });
    expect(box.can).toHaveBeenLastCalledWith(box.context.actor, 'config.write', {
      repository: '/repo',
      pipeline: 'restricted',
    });
  });

  it('preserves safe publication diagnostics but hides arbitrary pending refresh failures', async () => {
    const box = setup();
    const pending = await improvementDecisionHandlers.improvement_decision_request(
      command,
      box.context,
    );
    if (!('confirmationId' in pending)) throw new Error('expected pending');
    const preview = await box.preview();
    const reason = 'improvements.config_invalid: Invalid configuration fields: swarm.pipeline';
    box.preview.mockResolvedValue({ ...preview, rejectionOnly: true, staleReason: reason });
    await expect(
      improvementDecisionHandlers.improvement_decision_request(command, box.context),
    ).rejects.toMatchObject({ code: 'improvements.publication_blocked', message: reason });
    expect(
      await improvementDecisionHandlers.improvement_decision_pending(
        { confirmationId: pending.confirmationId },
        box.context,
      ),
    ).toMatchObject({ staleReason: reason });
    box.preview.mockRejectedValue(new Error('private configuration contents'));
    const refreshed = await improvementDecisionHandlers.improvement_decision_pending(
      { confirmationId: pending.confirmationId },
      box.context,
    );
    expect(refreshed.staleReason).toContain('accept is blocked');
    expect(refreshed.staleReason).not.toContain('private configuration');
  });
  it('cannot turn a valid programmatic login into consent when the independent presence port refuses', async () => {
    const box = setup();
    box.presence.mockResolvedValue(false);
    await expect(
      box.factory.localPanelAuthority.confirm(command, 'browser-session', 60_001, 'feature'),
    ).rejects.toThrow('native confirmation');
    expect(box.presence).toHaveBeenCalledWith({
      action: 'accept',
      repository: '/repo',
      pipeline: 'feature',
      expectedRevision: 1,
      previewDigest: 'digest',
      target: 'p',
      requestId: 'request',
    });
    expect(() =>
      box.factory.confirmed('browser-session', command, {
        sessionId: 'browser-session',
        expiresAt: 60_001,
        signature: '0'.repeat(64),
      }),
    ).toThrow('Decision access denied');
    const pending = await improvementDecisionHandlers.improvement_decision_request(
      command,
      box.context,
    );
    if (!('confirmationId' in pending)) throw new Error('expected pending');
    await expect(
      improvementDecisionHandlers.improvement_decision_confirm(
        { confirmationId: pending.confirmationId, session: 'browser-session' } as never,
        box.context,
      ),
    ).rejects.toThrow();
    expect(box.decide).not.toHaveBeenCalled();
  });
  it('rejects fabricated contexts, local/system writes, and read-only operator contexts', async () => {
    const { factory } = setup();
    for (const context of [
      { session: { actor: actorOf(user), human: true } },
      factory.read({ kind: 'local' }),
      factory.read({ kind: 'system' }),
      factory.read(actorOf(user)),
    ]) {
      await expect(factory.authorization.authorize(context, authorization)).rejects.toThrow(
        'Decision access denied',
      );
    }
  });
  it('requires a current session and binds every consent field; consumes once', async () => {
    const { factory, confirmed } = setup();
    expect(() => factory.confirmed('personal-token', command, {} as never)).toThrow(
      'Decision access denied',
    );
    expect(() => factory.confirmed('browser-session', command, undefined as never)).toThrow(
      'Decision access denied',
    );
    const proof = await confirmed();
    for (const change of [
      { repository: '/foreign' },
      { previewDigest: 'foreign' },
      { expectedRevision: 2 },
      { requestId: 'foreign' },
      { action: 'reject' as const },
      { proposalId: 'foreign' },
    ])
      await expect(
        factory.authorization.authorize(proof, { ...authorization, ...change }),
      ).rejects.toThrow();
    await expect(factory.authorization.authorize(proof, authorization)).resolves.toEqual({
      actor: 'operator',
    });
    await factory.authorization.confirm(proof, authorization);
    await expect(factory.authorization.confirm(proof, authorization)).rejects.toThrow();
    // Receipt replay still checks rights but does not require consuming the consent a second time.
    await expect(factory.authorization.authorize(proof, authorization)).resolves.toEqual({
      actor: 'operator',
    });
  });
  it('recognizes only the private panel signature for local browser consent', async () => {
    const { factory } = setup();
    const localProof = await factory.localPanelAuthority.confirm(
      command,
      'http-only-browser-session',
      60_001,
      'feature',
    );
    for (const change of [
      { signature: '0'.repeat(64) },
      { sessionId: 'other-browser' },
      { expiresAt: 60_002 },
    ])
      expect(() => factory.confirmedLocal({ ...localProof, ...change }, command)).toThrow(
        'Decision access denied',
      );
    expect(() =>
      factory.confirmedLocal(localProof, { ...command, previewDigest: 'other' }),
    ).toThrow();
    expect(() =>
      factory.confirmedLocal(localProof, {
        ...command,
        action: 'reject',
        reason: 'changed reason',
      }),
    ).toThrow();
    const context = factory.confirmedLocal(localProof, command);
    await expect(factory.authorization.authorize(context, authorization)).resolves.toEqual({
      actor: 'local',
    });
    await factory.authorization.confirm(context, authorization);
    await expect(factory.authorization.confirm(context, authorization)).rejects.toThrow();
  });
  it('binds rejection reason and the particular control decision in browser-session contexts', async () => {
    const { factory, confirmed } = setup();
    const rejection = await confirmed({
      ...command,
      action: 'reject',
      reason: 'reviewed reason',
    });
    await expect(
      factory.authorization.authorize(rejection, {
        ...authorization,
        action: 'reject',
        reason: 'substituted reason',
      }),
    ).rejects.toThrow();
    await expect(
      factory.authorization.authorize(rejection, {
        ...authorization,
        action: 'reject',
        reason: 'reviewed reason',
      }),
    ).resolves.toEqual({ actor: 'operator' });
    const { proposalId: _proposal, ...controlBinding } = command;
    const rollback = await confirmed({
      ...controlBinding,
      action: 'rollback',
      decisionId: 'original-decision',
    });
    await expect(
      factory.authorization.authorize(rollback, {
        ...authorization,
        action: 'rollback',
        decisionId: 'other-decision',
      }),
    ).rejects.toThrow();
    await expect(
      factory.authorization.authorize(rollback, {
        ...authorization,
        action: 'rollback',
        decisionId: 'original-decision',
      }),
    ).resolves.toEqual({ actor: 'operator' });
  });
  it.each(['revoke', 'logout', 'expire'] as const)('rechecks %s after preview', async (action) => {
    const box = setup();
    const proof = await box.confirmed();
    box[action]();
    await expect(box.factory.authorization.authorize(proof, authorization)).rejects.toThrow();
  });
  it('does not expose foreign project evidence', async () => {
    const { factory } = setup();
    await expect(
      factory.authorization.authorize(factory.read(actorOf(user)), {
        ...authorization,
        action: 'read',
        repository: '/foreign',
      }),
    ).rejects.toThrow();
  });
  it('checks source-run author and tag scoped restrictions before evidence access', async () => {
    const { factory, can } = setup();
    can.mockImplementation(
      (_actor, action, resource) =>
        action !== 'run.read' ||
        (resource.author === 'viewer' && resource.tags?.includes('public')),
    );
    await expect(
      factory.authorization.authorize(factory.read(actorOf(user)), {
        ...authorization,
        action: 'read',
      }),
    ).rejects.toThrow('Decision access denied');
    expect(can).toHaveBeenCalledWith(expect.anything(), 'run.read', {
      repository: '/repo',
      pipeline: 'feature',
      author: 'author',
      tags: ['private'],
    });
  });
  it('requests without effects, confirms with a browser session, rejects agent and auto-answer', async () => {
    const { context, decide, proof } = setup();
    const pending = await improvementDecisionHandlers.improvement_decision_request(
      command,
      context,
    );
    if (!('confirmationId' in pending)) throw new Error('expected pending');
    const localProof = await proof();
    expect(decide).not.toHaveBeenCalled();
    for (const actor of [{ kind: 'local' }, { kind: 'system' }]) {
      await expect(
        improvementDecisionHandlers.improvement_decision_confirm(
          { confirmationId: pending.confirmationId, session: 'agent-token', localProof },
          { ...context, actor } as IpcContext,
        ),
      ).rejects.toThrow();
    }
    expect(decide).not.toHaveBeenCalled();
    await expect(
      improvementDecisionHandlers.improvement_decision_confirm(
        { confirmationId: pending.confirmationId, session: 'browser-session', localProof },
        context,
      ),
    ).resolves.toMatchObject({ id: 'receipt' });
  });
  it('refuses stale digests, expired requests and confirmation by another user', async () => {
    const box = setup();
    await expect(
      improvementDecisionHandlers.improvement_decision_request(
        { ...command, previewDigest: 'stale' },
        box.context,
      ),
    ).rejects.toThrow('stale');
    const pending = await improvementDecisionHandlers.improvement_decision_request(
      command,
      box.context,
    );
    if (!('confirmationId' in pending)) throw new Error('expected pending');
    const localProof = await box.proof();
    await expect(
      improvementDecisionHandlers.improvement_decision_pending(
        { confirmationId: pending.confirmationId },
        { ...box.context, actor: actorOf({ ...user, id: 'other' }) },
      ),
    ).rejects.toThrow('another user');
    box.expire();
    await expect(
      improvementDecisionHandlers.improvement_decision_confirm(
        { confirmationId: pending.confirmationId, session: 'browser-session', localProof },
        box.context,
      ),
    ).rejects.toThrow('expired');
    expect(box.decide).not.toHaveBeenCalled();
  });
});
